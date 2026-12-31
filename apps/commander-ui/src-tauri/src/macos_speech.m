#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#import <AVFoundation/AVFoundation.h>
#import <ApplicationServices/ApplicationServices.h>
#include <math.h>
#include <string.h>

static void sp_copy_cstr(char *dst, size_t cap, NSString *src) {
    if (!dst || cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    const char *utf8 = [src UTF8String];
    if (!utf8) {
        dst[0] = '\0';
        return;
    }
    size_t len = strlen(utf8);
    if (len >= cap) len = cap - 1;
    memcpy(dst, utf8, len);
    dst[len] = '\0';
}

/// Fast (<1 ms) macOS AXUIElement focused element role + editability probe.
/// Returns 1 if a focused UI element role was retrieved, 0 otherwise.
int sp_macos_ax_focused_input(char *role_buf, size_t role_cap, int *out_editable) {
    if (role_buf && role_cap > 0) role_buf[0] = '\0';
    if (out_editable) *out_editable = 0;

    @autoreleasepool {
        if (!AXIsProcessTrusted()) {
            return 0;
        }
        AXUIElementRef sys = AXUIElementCreateSystemWide();
        if (!sys) return 0;

        CFTypeRef focused_ref = NULL;
        AXError err = AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute, &focused_ref);
        CFRelease(sys);
        if (err != kAXErrorSuccess || !focused_ref) {
            return 0;
        }

        AXUIElementRef focused = (AXUIElementRef)focused_ref;
        CFTypeRef role_ref = NULL;
        int got_role = 0;
        if (AXUIElementCopyAttributeValue(focused, kAXRoleAttribute, &role_ref) == kAXErrorSuccess && role_ref) {
            if (CFGetTypeID(role_ref) == CFStringGetTypeID()) {
                NSString *role_ns = (__bridge NSString *)role_ref;
                sp_copy_cstr(role_buf, role_cap, role_ns);
                got_role = ([role_ns length] > 0) ? 1 : 0;

                if (out_editable) {
                    Boolean settable = false;
                    AXError set_err = AXUIElementIsAttributeSettable(focused, kAXValueAttribute, &settable);
                    BOOL role_editable =
                        [role_ns isEqualToString:@"AXTextField"] ||
                        [role_ns isEqualToString:@"AXTextArea"] ||
                        [role_ns isEqualToString:@"AXComboBox"] ||
                        [role_ns isEqualToString:@"AXSearchField"] ||
                        [role_ns isEqualToString:@"AXWebArea"];
                    if ((set_err == kAXErrorSuccess && settable) || role_editable) {
                        *out_editable = 1;
                    }
                }
            }
            CFRelease(role_ref);
        }

        CFRelease(focused_ref);
        return got_role;
    }
}

/// Reports both general availability (including server-backed macOS dictation)
/// and fully on-device offline pack availability for a BCP-47 locale.
void sp_macos_speech_status(const char *locale_id, int *out_available, int *out_on_device) {
    if (out_available) *out_available = 0;
    if (out_on_device) *out_on_device = 0;
    @autoreleasepool {
        if (!locale_id || locale_id[0] == '\0') return;
        NSString *loc_str = [NSString stringWithUTF8String:locale_id];
        if (!loc_str) return;
        NSLocale *loc = [NSLocale localeWithLocaleIdentifier:loc_str];
        SFSpeechRecognizer *rec = [[SFSpeechRecognizer alloc] initWithLocale:loc];
        if (!rec) return;
        BOOL avail = rec.isAvailable;
        if (out_available) *out_available = avail ? 1 : 0;
        if (out_on_device) *out_on_device = (avail && rec.supportsOnDeviceRecognition) ? 1 : 0;
    }
}

/// Checks whether Apple's Speech.framework supports fully on-device (offline) recognition
/// for the requested BCP-47 locale (e.g., "hu-HU", "en-US").
int sp_macos_speech_supports_on_device(const char *locale_id) {
    int avail = 0;
    int on_dev = 0;
    sp_macos_speech_status(locale_id, &avail, &on_dev);
    return on_dev;
}

/// Transcribes a local 16 kHz PCM WAV file via Apple Speech.framework.
/// When `allow_server` is 0, strictly enforces `requiresOnDeviceRecognition = YES`.
/// When `allow_server` is 1 (explicit user opt-in), allows macOS system dictation fallback.
/// Returns 1 on success (transcript written to out_buf), 0 on unavailable/error (reason in err_buf).
int sp_macos_speech_transcribe_wav(
    const char *wav_path,
    const char *locale_id,
    const char *hints_nl,
    int allow_server,
    char *out_buf,
    size_t out_cap,
    char *err_buf,
    size_t err_cap
) {
    if (out_buf && out_cap > 0) out_buf[0] = '\0';
    if (err_buf && err_cap > 0) err_buf[0] = '\0';

    @autoreleasepool {
        if (!wav_path || wav_path[0] == '\0') {
            sp_copy_cstr(err_buf, err_cap, @"Empty WAV path");
            return 0;
        }
        NSString *loc_str = (locale_id && locale_id[0] != '\0')
            ? [NSString stringWithUTF8String:locale_id]
            : @"hu-HU";
        NSLocale *loc = [NSLocale localeWithLocaleIdentifier:loc_str ?: @"hu-HU"];
        SFSpeechRecognizer *rec = [[SFSpeechRecognizer alloc] initWithLocale:loc];
        if (!rec || !rec.isAvailable) {
            sp_copy_cstr(err_buf, err_cap, @"Apple Speech recognizer unavailable");
            return 0;
        }
        if (!allow_server && !rec.supportsOnDeviceRecognition) {
            sp_copy_cstr(err_buf, err_cap, @"On-device Apple Speech pack not installed for locale");
            return 0;
        }

        SFSpeechRecognizerAuthorizationStatus auth = [SFSpeechRecognizer authorizationStatus];
        if (auth == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
            dispatch_semaphore_t auth_sem = dispatch_semaphore_create(0);
            __block SFSpeechRecognizerAuthorizationStatus resolved = SFSpeechRecognizerAuthorizationStatusDenied;
            [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus s) {
                resolved = s;
                dispatch_semaphore_signal(auth_sem);
            }];
            dispatch_time_t auth_wait = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(12 * NSEC_PER_SEC));
            if (dispatch_semaphore_wait(auth_sem, auth_wait) != 0) {
                sp_copy_cstr(err_buf, err_cap, @"Speech authorization timed out");
                return 0;
            }
            auth = resolved;
        }
        if (auth != SFSpeechRecognizerAuthorizationStatusAuthorized) {
            sp_copy_cstr(err_buf, err_cap, @"Speech recognition permission not granted");
            return 0;
        }

        NSString *path_ns = [NSString stringWithUTF8String:wav_path];
        NSURL *url = [NSURL fileURLWithPath:path_ns];
        SFSpeechURLRecognitionRequest *req = [[SFSpeechURLRecognitionRequest alloc] initWithURL:url];
        req.requiresOnDeviceRecognition = (rec.supportsOnDeviceRecognition || !allow_server) ? YES : NO;
        req.shouldReportPartialResults = NO;
        if (@available(macOS 13.0, *)) {
            req.addsPunctuation = YES;
        }
        if (hints_nl && hints_nl[0] != '\0') {
            NSString *raw_hints = [NSString stringWithUTF8String:hints_nl];
            if (raw_hints) {
                NSMutableArray<NSString *> *filtered = [NSMutableArray array];
                for (NSString *line in [raw_hints componentsSeparatedByString:@"\n"]) {
                    NSString *trim = [line stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if ([trim length] > 0 && [filtered count] < 40) {
                        [filtered addObject:trim];
                    }
                }
                if ([filtered count] > 0) {
                    req.contextualStrings = filtered;
                }
            }
        }

        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block BOOL ok = NO;
        __block NSString *final_text = @"";
        __block NSString *err_text = @"";

        SFSpeechRecognitionTask *task = [rec recognitionTaskWithRequest:req resultHandler:^(SFSpeechRecognitionResult * _Nullable result, NSError * _Nullable error) {
            if (error) {
                err_text = error.localizedDescription ?: @"Apple Speech error";
                dispatch_semaphore_signal(sem);
                return;
            }
            if (result) {
                if (result.bestTranscription && result.bestTranscription.formattedString) {
                    final_text = result.bestTranscription.formattedString;
                }
                if (result.isFinal) {
                    ok = YES;
                    dispatch_semaphore_signal(sem);
                }
            }
        }];

        dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(25 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(sem, timeout) != 0) {
            [task cancel];
            sp_copy_cstr(err_buf, err_cap, @"Apple Speech transcription timed out (25 s)");
            return 0;
        }
        if (!ok) {
            sp_copy_cstr(err_buf, err_cap, [err_text length] > 0 ? err_text : @"Apple Speech failed");
            return 0;
        }
        sp_copy_cstr(out_buf, out_cap, final_text);
        return 1;
    }
}

// =========================================================================
// Native CoreAudio AVAudioEngine 16 kHz mono float32 recorder (macOS)
// =========================================================================

static const NSUInteger kSpMaxSamples = 16000UL * 3600UL; // 60 minutes per un-drained segment (unlimited with chunk draining)
static NSObject *g_audio_lock = nil;
static AVAudioEngine *g_audio_engine = nil;
static NSMutableData *g_pcm_buf = nil;
static float g_live_level = 0.0f;
static BOOL g_recording = NO;
static BOOL g_paused = NO;

static NSObject *sp_audio_lock(void) {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        g_audio_lock = [[NSObject alloc] init];
    });
    return g_audio_lock;
}

static void sp_audio_stop_locked(void) {
    if (g_audio_engine) {
        @try {
            [[g_audio_engine inputNode] removeTapOnBus:0];
        } @catch (__unused NSException *ex) {
            // ignore
        }
        [g_audio_engine stop];
        g_audio_engine = nil;
    }
    g_recording = NO;
    g_paused = NO;
    g_live_level = 0.0f;
}

/// Starts native CoreAudio microphone recording converted to 16 kHz mono float32.
/// Returns 1 on success, 0 on error (message written to err_buf).
int sp_macos_audio_start(char *err_buf, size_t err_cap) {
    if (err_buf && err_cap > 0) err_buf[0] = '\0';
    @autoreleasepool {
        AVAuthorizationStatus auth = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (auth == AVAuthorizationStatusDenied || auth == AVAuthorizationStatusRestricted) {
            sp_copy_cstr(err_buf, err_cap, @"Microphone permission denied in macOS Privacy settings");
            return 0;
        }
        if (auth == AVAuthorizationStatusNotDetermined) {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            __block BOOL granted = NO;
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL g) {
                granted = g;
                dispatch_semaphore_signal(sem);
            }];
            dispatch_time_t wait = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(15 * NSEC_PER_SEC));
            if (dispatch_semaphore_wait(sem, wait) != 0 || !granted) {
                sp_copy_cstr(err_buf, err_cap, @"Microphone permission not granted");
                return 0;
            }
        }

        @synchronized (sp_audio_lock()) {
            sp_audio_stop_locked();
            g_pcm_buf = [NSMutableData dataWithCapacity:16000 * 10 * sizeof(float)];
            AVAudioEngine *engine = [[AVAudioEngine alloc] init];
            AVAudioInputNode *input = engine.inputNode;
            if (!input) {
                sp_copy_cstr(err_buf, err_cap, @"No CoreAudio input device available");
                return 0;
            }
            AVAudioFormat *inFmt = [input outputFormatForBus:0];
            if (!inFmt || inFmt.sampleRate <= 0 || inFmt.channelCount == 0) {
                sp_copy_cstr(err_buf, err_cap, @"Invalid CoreAudio input format");
                return 0;
            }
            AVAudioFormat *dstFmt = [[AVAudioFormat alloc]
                initWithCommonFormat:AVAudioPCMFormatFloat32
                sampleRate:16000.0
                channels:1
                interleaved:NO];
            if (!dstFmt) {
                sp_copy_cstr(err_buf, err_cap, @"Failed to allocate 16 kHz output format");
                return 0;
            }
            AVAudioConverter *conv = [[AVAudioConverter alloc] initFromFormat:inFmt toFormat:dstFmt];
            if (!conv) {
                sp_copy_cstr(err_buf, err_cap, @"Failed to create AVAudioConverter");
                return 0;
            }

            double ratio = 16000.0 / inFmt.sampleRate;
            [input installTapOnBus:0 bufferSize:1024 format:inFmt block:^(AVAudioPCMBuffer * _Nonnull buffer, __unused AVAudioTime * _Nonnull when) {
                if (!buffer || buffer.frameLength == 0) return;
                AVAudioFrameCount outCap = (AVAudioFrameCount)ceil((double)buffer.frameLength * ratio) + 64;
                AVAudioPCMBuffer *outBuf = [[AVAudioPCMBuffer alloc] initWithPCMFormat:dstFmt frameCapacity:outCap];
                if (!outBuf) return;

                __block BOOL consumed = NO;
                NSError *convErr = nil;
                AVAudioConverterOutputStatus st = [conv convertToBuffer:outBuf error:&convErr withInputFromBlock:^AVAudioBuffer * _Nullable(__unused AVAudioPacketCount inNumberOfPackets, AVAudioConverterInputStatus * _Nonnull outStatus) {
                    if (consumed) {
                        *outStatus = AVAudioConverterInputStatus_NoDataNow;
                        return nil;
                    }
                    consumed = YES;
                    *outStatus = AVAudioConverterInputStatus_HaveData;
                    return buffer;
                }];
                if (convErr || (st != AVAudioConverterOutputStatus_HaveData && st != AVAudioConverterOutputStatus_InputRanDry)) {
                    return;
                }
                AVAudioFrameCount n = outBuf.frameLength;
                if (n == 0 || !outBuf.floatChannelData) return;
                const float *samples = outBuf.floatChannelData[0];

                double sumSq = 0.0;
                for (AVAudioFrameCount i = 0; i < n; i++) {
                    double v = (double)samples[i];
                    sumSq += v * v;
                }
                float rms = (float)sqrt(sumSq / (double)n);
                float level = rms * 14.0f;
                if (level > 1.0f) level = 1.0f;

                @synchronized (sp_audio_lock()) {
                    if (!g_recording || !g_pcm_buf) return;
                    if (g_paused) {
                        g_live_level = 0.0f;
                        return;
                    }
                    g_live_level = level;
                    NSUInteger curSamples = [g_pcm_buf length] / sizeof(float);
                    if (curSamples < kSpMaxSamples) {
                        NSUInteger allow = kSpMaxSamples - curSamples;
                        NSUInteger take = ((NSUInteger)n < allow) ? (NSUInteger)n : allow;
                        [g_pcm_buf appendBytes:samples length:take * sizeof(float)];
                    }
                }
            }];

            [engine prepare];
            NSError *startErr = nil;
            if (![engine startAndReturnError:&startErr]) {
                @try { [input removeTapOnBus:0]; } @catch (__unused NSException *ex) {}
                sp_copy_cstr(err_buf, err_cap, startErr.localizedDescription ?: @"AVAudioEngine failed to start");
                return 0;
            }
            g_audio_engine = engine;
            g_recording = YES;
            g_paused = NO;
            g_live_level = 0.0f;
            return 1;
        }
    }
}

void sp_macos_audio_set_paused(int paused) {
    @synchronized (sp_audio_lock()) {
        g_paused = paused ? YES : NO;
        if (g_paused) g_live_level = 0.0f;
    }
}

float sp_macos_audio_level(void) {
    @synchronized (sp_audio_lock()) {
        return (g_recording && !g_paused) ? g_live_level : 0.0f;
    }
}

static void sp_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
    p[2] = (uint8_t)((v >> 16) & 0xFF);
    p[3] = (uint8_t)((v >> 24) & 0xFF);
}

static void sp_write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
}

static int sp_write_pcm_wav_file(
    NSData *snapshot,
    const char *wav_out_path,
    float *out_peak_rms,
    int *out_duration_ms,
    char *err_buf,
    size_t err_cap
) {
    if (!wav_out_path || wav_out_path[0] == '\0') {
        sp_copy_cstr(err_buf, err_cap, @"Empty output WAV path");
        return 0;
    }
    NSUInteger numSamples = snapshot ? ([snapshot length] / sizeof(float)) : 0;
    const float *pcm = snapshot ? (const float *)[snapshot bytes] : NULL;

    float peakRms = 0.0f;
    if (pcm && numSamples > 0) {
        NSUInteger win = 320;
        for (NSUInteger i = 0; i < numSamples; i += win) {
            NSUInteger end = i + win;
            if (end > numSamples) end = numSamples;
            double sumSq = 0.0;
            for (NSUInteger j = i; j < end; j++) {
                double v = (double)pcm[j];
                sumSq += v * v;
            }
            float rms = (float)sqrt(sumSq / (double)(end - i));
            if (rms > peakRms) peakRms = rms;
        }
    }
    int durMs = (int)(((long long)numSamples * 1000LL) / 16000LL);
    if (out_peak_rms) *out_peak_rms = peakRms;
    if (out_duration_ms) *out_duration_ms = durMs;

    uint32_t dataLen = (uint32_t)(numSamples * sizeof(int16_t));
    NSMutableData *wav = [NSMutableData dataWithLength:44 + dataLen];
    uint8_t *dst = (uint8_t *)[wav mutableBytes];
    memcpy(dst + 0, "RIFF", 4);
    sp_write_u32_le(dst + 4, 36 + dataLen);
    memcpy(dst + 8, "WAVE", 4);
    memcpy(dst + 12, "fmt ", 4);
    sp_write_u32_le(dst + 16, 16);
    sp_write_u16_le(dst + 20, 1);
    sp_write_u16_le(dst + 22, 1);
    sp_write_u32_le(dst + 24, 16000);
    sp_write_u32_le(dst + 28, 32000);
    sp_write_u16_le(dst + 32, 2);
    sp_write_u16_le(dst + 34, 16);
    memcpy(dst + 36, "data", 4);
    sp_write_u32_le(dst + 40, dataLen);

    int16_t *out16 = (int16_t *)(dst + 44);
    for (NSUInteger i = 0; i < numSamples; i++) {
        float s = pcm[i];
        if (s > 1.0f) s = 1.0f;
        if (s < -1.0f) s = -1.0f;
        out16[i] = (s < 0.0f) ? (int16_t)(s * 32768.0f) : (int16_t)(s * 32767.0f);
    }

    NSString *pathNs = [NSString stringWithUTF8String:wav_out_path];
    NSError *writeErr = nil;
    if (![wav writeToFile:pathNs options:NSDataWritingAtomic error:&writeErr]) {
        sp_copy_cstr(err_buf, err_cap, writeErr.localizedDescription ?: @"Failed to write WAV file");
        return 0;
    }
    return 1;
}

/// Drains accumulated PCM samples to a WAV file WITHOUT stopping the engine (for unlimited chunked recording).
int sp_macos_audio_drain_wav(
    const char *wav_out_path,
    float *out_peak_rms,
    int *out_duration_ms,
    char *err_buf,
    size_t err_cap
) {
    if (out_peak_rms) *out_peak_rms = 0.0f;
    if (out_duration_ms) *out_duration_ms = 0;
    if (err_buf && err_cap > 0) err_buf[0] = '\0';

    @autoreleasepool {
        NSData *snapshot = nil;
        @synchronized (sp_audio_lock()) {
            snapshot = g_pcm_buf ? [g_pcm_buf copy] : nil;
            if (g_pcm_buf) [g_pcm_buf setLength:0];
        }
        return sp_write_pcm_wav_file(snapshot, wav_out_path, out_peak_rms, out_duration_ms, err_buf, err_cap);
    }
}

/// Stops native recording and writes a 44-byte RIFF PCM16 mono 16 kHz WAV file.
/// Returns 1 on success, 0 on error.
int sp_macos_audio_stop_wav(
    const char *wav_out_path,
    float *out_peak_rms,
    int *out_duration_ms,
    char *err_buf,
    size_t err_cap
) {
    if (out_peak_rms) *out_peak_rms = 0.0f;
    if (out_duration_ms) *out_duration_ms = 0;
    if (err_buf && err_cap > 0) err_buf[0] = '\0';

    @autoreleasepool {
        NSData *snapshot = nil;
        @synchronized (sp_audio_lock()) {
            sp_audio_stop_locked();
            snapshot = g_pcm_buf ? [g_pcm_buf copy] : nil;
            g_pcm_buf = nil;
        }
        return sp_write_pcm_wav_file(snapshot, wav_out_path, out_peak_rms, out_duration_ms, err_buf, err_cap);
    }
}

void sp_macos_audio_cancel(void) {
    @synchronized (sp_audio_lock()) {
        sp_audio_stop_locked();
        g_pcm_buf = nil;
    }
}
