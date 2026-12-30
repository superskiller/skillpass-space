#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#import <ApplicationServices/ApplicationServices.h>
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

/// Checks whether Apple's Speech.framework supports fully on-device (offline) recognition
/// for the requested BCP-47 locale (e.g., "hu-HU", "en-US").
int sp_macos_speech_supports_on_device(const char *locale_id) {
    @autoreleasepool {
        if (!locale_id || locale_id[0] == '\0') return 0;
        NSString *loc_str = [NSString stringWithUTF8String:locale_id];
        if (!loc_str) return 0;
        NSLocale *loc = [NSLocale localeWithLocaleIdentifier:loc_str];
        SFSpeechRecognizer *rec = [[SFSpeechRecognizer alloc] initWithLocale:loc];
        if (!rec || !rec.isAvailable) return 0;
        return rec.supportsOnDeviceRecognition ? 1 : 0;
    }
}

/// Transcribes a local 16 kHz PCM WAV file strictly on-device via Apple Speech.framework.
/// Returns 1 on success (transcript written to out_buf), 0 on unavailable/error (reason in err_buf).
int sp_macos_speech_transcribe_wav(
    const char *wav_path,
    const char *locale_id,
    const char *hints_nl,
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
        if (!rec.supportsOnDeviceRecognition) {
            sp_copy_cstr(err_buf, err_cap, @"On-device Apple Speech pack not installed for locale");
            return 0;
        }

        SFSpeechRecognizerAuthorizationStatus auth = [SFSpeechRecognizer authorizationStatus];
        if (auth == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
            dispatch_semaphore_t auth_sem = dispatch_semaphore_create(0);
            __block SFSpeechRecognizerAuthorizationStatus resolved = auth;
            [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus st) {
                resolved = st;
                dispatch_semaphore_signal(auth_sem);
            }];
            dispatch_time_t auth_wait = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(15 * NSEC_PER_SEC));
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
        req.requiresOnDeviceRecognition = YES;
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

        dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(20 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(sem, timeout) != 0) {
            [task cancel];
            sp_copy_cstr(err_buf, err_cap, @"Apple Speech transcription timed out (20 s)");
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
