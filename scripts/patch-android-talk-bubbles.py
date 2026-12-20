#!/usr/bin/env python3
"""
Patches the Tauri-generated Android project (`src-tauri/gen/android`) with:
1. Play-compliant Notifications & Android 11+ Bubbles API (NO SYSTEM_ALERT_WINDOW).
2. Inline Reply (`RemoteInput` + `TalkReplyReceiver`) directly from the notification shade.
3. Native `TalkBubbleActivity` embedded floating Messenger-style mini-chat window.
4. EU-datacenter, Big-Tech-independent `TalkPushForegroundService` (`dataSync`) polling local daemon.
5. `MainActivity.kt` JavascriptInterface bridge extensions.

Idempotent: safe to run multiple times on the same Android directory.
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path


MANIFEST_PERMS = [
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
]

MANIFEST_COMPONENTS = """
        <activity
            android:name=".TalkBubbleActivity"
            android:allowEmbedded="true"
            android:resizeableActivity="true"
            android:documentLaunchMode="always"
            android:exported="false"
            android:label="TalkPass Chat"
            android:theme="@android:style/Theme.DeviceDefault.NoActionBar" />
        <receiver
            android:name=".TalkReplyReceiver"
            android:exported="false" />
        <service
            android:name=".TalkPushForegroundService"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
    </application>"""


def patch_manifest(manifest_path: Path) -> None:
    text = manifest_path.read_text(encoding="utf-8")
    missing = [p for p in MANIFEST_PERMS if p.split('"')[1] not in text]
    if missing:
        block = "\n    ".join(missing)
        text = text.replace("<application", f"{block}\n    <application", 1)

    if "TalkBubbleActivity" not in text:
        if "</application>" not in text:
            raise RuntimeError("Missing </application> in AndroidManifest.xml")
        text = text.replace("</application>", MANIFEST_COMPONENTS, 1)

    manifest_path.write_text(text, encoding="utf-8")


def patch_gradle(gradle_path: Path) -> None:
    if not gradle_path.exists():
        return
    gtxt = gradle_path.read_text(encoding="utf-8")
    if "androidx.core:core-ktx" not in gtxt and "dependencies {" in gtxt:
        gtxt = gtxt.replace(
            "dependencies {",
            'dependencies {\n    implementation("androidx.core:core-ktx:1.13.1")',
            1,
        )
        gradle_path.write_text(gtxt, encoding="utf-8")


def write_kotlin_helpers(pkg_dir: Path, package_name: str) -> None:
    (pkg_dir / "TalkNotificationHelper.kt").write_text(
        f"""package {package_name}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import kotlin.math.abs

object TalkNotificationHelper {{
  const val CHANNEL_MESSAGES = "talkpass_messages"
  const val CHANNEL_BG_SYNC = "talkpass_bg_sync"
  const val KEY_REPLY_TEXT = "key_talk_reply"
  const val EXTRA_CHANNEL_ID = "extra_talk_channel_id"
  const val EXTRA_CHANNEL_NAME = "extra_talk_channel_name"
  const val PREFS_NAME = "skillpass_talk_push"
  const val PREF_DAEMON_URL = "daemon_url"
  const val PREF_DAEMON_TOKEN = "daemon_token"
  const val PREF_BG_ENABLED = "bg_enabled"
  const val PREF_SELF_NAME = "self_display_name"

  private val AVATAR_COLORS = intArrayOf(
    0xFF2563EB.toInt(),
    0xFF0F766E.toInt(),
    0xFF7C3AED.toInt(),
    0xFFDB2777.toInt(),
    0xFFEA580C.toInt(),
    0xFF059669.toInt(),
    0xFF4F46E5.toInt(),
    0xFF0284C7.toInt()
  )

  fun ensureChannels(context: Context) {{
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

    val msgChannel = NotificationChannel(
      CHANNEL_MESSAGES,
      "TalkPass Üzenetek",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {{
      description = "SkillPass TalkPass P2P és felhős üzenetek"
      enableVibration(true)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {{
        setAllowBubbles(true)
      }}
    }}
    nm.createNotificationChannel(msgChannel)

    val syncChannel = NotificationChannel(
      CHANNEL_BG_SYNC,
      "TalkPass Háttérszinkron",
      NotificationManager.IMPORTANCE_LOW
    ).apply {{
      description = "EU adatközpontban (Iron Mountain AMS-1, Haarlem) futó, kliensoldali SPZK1 titkosított P2P kapcsolat"
      setShowBadge(false)
      setSound(null, null)
    }}
    nm.createNotificationChannel(syncChannel)
  }}

  fun areNotificationsGranted(context: Context): Boolean {{
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }}

  fun areBubblesEnabled(context: Context): Boolean {{
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {{
      nm.bubblePreference != NotificationManager.BUBBLE_PREFERENCE_NONE
    }} else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {{
      nm.getNotificationChannel(CHANNEL_MESSAGES)?.canBubble() == true
    }} else {{
      false
    }}
  }}

  fun openSystemBubbleSettings(context: Context): Boolean {{
    return try {{
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {{
        Intent(Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS).apply {{
          putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }}
      }} else {{
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {{
          putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }}
      }}
      context.startActivity(intent)
      true
    }} catch (_: Exception) {{
      false
    }}
  }}

  private fun initialsFor(label: String): String {{
    val clean = label.replace(Regex("^[#@]+"), "").trim()
    if (clean.isEmpty()) return "TP"
    val parts = clean.split(Regex("[\\\\s._-]+")).filter {{ it.isNotEmpty() }}
    return if (parts.size >= 2) {{
      (parts[0].take(1) + parts[1].take(1)).uppercase()
    }} else {{
      clean.take(2).uppercase()
    }}
  }}

  private fun buildAvatarIcon(seedKey: String, label: String): IconCompat {{
    val bmp = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bmp)
    val bgColor = AVATAR_COLORS[abs(seedKey.hashCode()) % AVATAR_COLORS.size]
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {{
      color = bgColor
      style = Paint.Style.FILL
    }}
    canvas.drawCircle(64f, 64f, 62f, paint)
    val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {{
      color = Color.WHITE
      textSize = 46f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      textAlign = Paint.Align.CENTER
    }}
    val fm = textPaint.fontMetrics
    val baseline = 64f - (fm.ascent + fm.descent) / 2f
    canvas.drawText(initialsFor(label), 64f, baseline, textPaint)
    return IconCompat.createWithAdaptiveBitmap(bmp)
  }}

  fun showIncomingMessageNotification(
    context: Context,
    channelId: String,
    channelName: String,
    senderName: String,
    body: String,
    bubbleEnabled: Boolean,
    soundEnabled: Boolean
  ) {{
    ensureChannels(context)
    val cleanChannelId = channelId.ifBlank {{ "chn_general" }}
    val displayChannel = channelName.ifBlank {{ "TalkPass" }}
    val displaySender = senderName.ifBlank {{ "TalkPass" }}
    val notifId = 22000 + abs(cleanChannelId.hashCode() % 10000)
    val shortcutId = "talk_$cleanChannelId"
    val icon = buildAvatarIcon(cleanChannelId, displaySender)

    val person = Person.Builder()
      .setName(displaySender)
      .setKey(shortcutId)
      .setIcon(icon)
      .setImportant(true)
      .build()

    val openMainIntent = Intent(context, MainActivity::class.java).apply {{
      action = Intent.ACTION_VIEW
      putExtra(EXTRA_CHANNEL_ID, cleanChannelId)
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }}
    val immutableFlags = PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
    val mutableFlags = PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0

    val contentPi = PendingIntent.getActivity(context, notifId, openMainIntent, immutableFlags)

    val shortcut = ShortcutInfoCompat.Builder(context, shortcutId)
      .setLongLived(true)
      .setShortLabel(displayChannel)
      .setLongLabel("$displaySender · #$displayChannel")
      .setIcon(icon)
      .setPerson(person)
      .setIntent(openMainIntent)
      .build()
    try {{
      ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)
    }} catch (_: Exception) {{}}

    val replyRemoteInput = RemoteInput.Builder(KEY_REPLY_TEXT)
      .setLabel("Válasz írása...")
      .build()
    val replyIntent = Intent(context, TalkReplyReceiver::class.java).apply {{
      putExtra(EXTRA_CHANNEL_ID, cleanChannelId)
      putExtra(EXTRA_CHANNEL_NAME, displayChannel)
    }}
    val replyPi = PendingIntent.getBroadcast(context, notifId + 1, replyIntent, mutableFlags)
    val replyAction = NotificationCompat.Action.Builder(
      android.R.drawable.ic_menu_send,
      "Válasz",
      replyPi
    )
      .addRemoteInput(replyRemoteInput)
      .setAllowGeneratedReplies(true)
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
      .build()

    val msgStyle = NotificationCompat.MessagingStyle(person)
      .setConversationTitle("#$displayChannel")
      .setGroupConversation(true)
      .addMessage(body.ifBlank {{ "Új üzenet" }}, System.currentTimeMillis(), person)

    val builder = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(displaySender)
      .setContentText(body)
      .setStyle(msgStyle)
      .setShortcutId(shortcutId)
      .addPerson(person)
      .setContentIntent(contentPi)
      .addAction(replyAction)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setOnlyAlertOnce(false)

    if (!soundEnabled) {{
      builder.setSilent(true)
    }}

    if (bubbleEnabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {{
      val bubbleIntent = Intent(context, TalkBubbleActivity::class.java).apply {{
        putExtra(EXTRA_CHANNEL_ID, cleanChannelId)
        putExtra(EXTRA_CHANNEL_NAME, displayChannel)
      }}
      val bubblePi = PendingIntent.getActivity(context, notifId + 2, bubbleIntent, mutableFlags)
      val bubbleMeta = NotificationCompat.BubbleMetadata.Builder(bubblePi, icon)
        .setDesiredHeight(560)
        .setAutoExpandBubble(false)
        .setSuppressNotification(false)
        .build()
      builder.setBubbleMetadata(bubbleMeta)
    }}

    try {{
      NotificationManagerCompat.from(context).notify(notifId, builder.build())
    }} catch (_: SecurityException) {{}}
  }}
}}
""",
        encoding="utf-8",
    )

    (pkg_dir / "TalkReplyReceiver.kt").write_text(
        f"""package {package_name}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class TalkReplyReceiver : BroadcastReceiver() {{
  override fun onReceive(context: Context, intent: Intent) {{
    val results = RemoteInput.getResultsFromIntent(intent) ?: return
    val replyText = results.getCharSequence(TalkNotificationHelper.KEY_REPLY_TEXT)?.toString()?.trim()
    if (replyText.isNullOrEmpty()) return
    val channelId = intent.getStringExtra(TalkNotificationHelper.EXTRA_CHANNEL_ID) ?: return
    val channelName = intent.getStringExtra(TalkNotificationHelper.EXTRA_CHANNEL_NAME) ?: "TalkPass"
    val pendingResult = goAsync()

    Thread {{
      try {{
        val prefs = context.getSharedPreferences(TalkNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        val baseUrl = prefs.getString(TalkNotificationHelper.PREF_DAEMON_URL, "") ?: ""
        val token = prefs.getString(TalkNotificationHelper.PREF_DAEMON_TOKEN, "") ?: ""
        val sender = prefs.getString(TalkNotificationHelper.PREF_SELF_NAME, "Android") ?: "Android"
        if (baseUrl.isNotBlank()) {{
          val endpoint = URL("${{baseUrl.trimEnd('/')}}/api/talk/channels/$channelId/messages")
          val conn = (endpoint.openConnection() as HttpURLConnection).apply {{
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 4000
            readTimeout = 4000
            setRequestProperty("Content-Type", "application/json")
            if (token.isNotBlank()) {{
              setRequestProperty("X-FilePass-Token", token)
            }}
          }}
          val body = JSONObject().apply {{
            put("sender", sender)
            put("kind", "text")
            put("body", replyText)
          }}.toString()
          OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {{ it.write(body) }}
          conn.responseCode
          conn.disconnect()
        }}
        TalkNotificationHelper.showIncomingMessageNotification(
          context = context,
          channelId = channelId,
          channelName = channelName,
          senderName = sender,
          body = "Te: $replyText",
          bubbleEnabled = false,
          soundEnabled = false
        )
      }} catch (_: Exception) {{
      }} finally {{
        pendingResult.finish()
      }}
    }}.start()
  }}
}}
""",
        encoding="utf-8",
    )

    (pkg_dir / "TalkBubbleActivity.kt").write_text(
        f"""package {package_name}

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class TalkBubbleActivity : Activity() {{
  private val handler = Handler(Looper.getMainLooper())
  private var channelId: String = "chn_general"
  private var channelName: String = "TalkPass"
  private lateinit var messagesScroll: ScrollView
  private lateinit var messagesBox: LinearLayout
  private lateinit var inputField: EditText
  private var alive = false

  private val pollRunnable = object : Runnable {{
    override fun run() {{
      if (!alive) return
      fetchMessagesAsync()
      handler.postDelayed(this, 2500L)
    }}
  }}

  override fun onCreate(savedInstanceState: Bundle?) {{
    super.onCreate(savedInstanceState)
    channelId = intent?.getStringExtra(TalkNotificationHelper.EXTRA_CHANNEL_ID) ?: "chn_general"
    channelName = intent?.getStringExtra(TalkNotificationHelper.EXTRA_CHANNEL_NAME) ?: "TalkPass"

    val root = LinearLayout(this).apply {{
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(Color.parseColor("#0F172A"))
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    }}

    val header = LinearLayout(this).apply {{
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(24, 18, 16, 18)
      setBackgroundColor(Color.parseColor("#1E293B"))
    }}
    val titleView = TextView(this).apply {{
      text = "#$channelName · TalkPass"
      setTextColor(Color.WHITE)
      textSize = 15f
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }}
    val openAppBtn = Button(this).apply {{
      text = "App"
      setOnClickListener {{
        val openMain = Intent(this@TalkBubbleActivity, MainActivity::class.java).apply {{
          action = Intent.ACTION_VIEW
          putExtra(TalkNotificationHelper.EXTRA_CHANNEL_ID, channelId)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }}
        startActivity(openMain)
        finish()
      }}
    }}
    header.addView(titleView)
    header.addView(openAppBtn)

    messagesScroll = ScrollView(this).apply {{
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
    }}
    messagesBox = LinearLayout(this).apply {{
      orientation = LinearLayout.VERTICAL
      setPadding(20, 16, 20, 16)
    }}
    messagesScroll.addView(messagesBox)

    val composer = LinearLayout(this).apply {{
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(16, 12, 16, 16)
      setBackgroundColor(Color.parseColor("#1E293B"))
    }}
    inputField = EditText(this).apply {{
      hint = "Üzenet küldése..."
      setHintTextColor(Color.parseColor("#94A3B8"))
      setTextColor(Color.WHITE)
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }}
    val sendBtn = Button(this).apply {{
      text = "Küldés"
      setOnClickListener {{
        val txt = inputField.text.toString().trim()
        if (txt.isNotEmpty()) {{
          inputField.setText("")
          sendMessageAsync(txt)
        }}
      }}
    }}
    composer.addView(inputField)
    composer.addView(sendBtn)

    root.addView(header)
    root.addView(messagesScroll)
    root.addView(composer)
    setContentView(root)
  }}

  override fun onResume() {{
    super.onResume()
    alive = true
    handler.post(pollRunnable)
  }}

  override fun onPause() {{
    alive = false
    handler.removeCallbacks(pollRunnable)
    super.onPause()
  }}

  private fun fetchMessagesAsync() {{
    Thread {{
      try {{
        val prefs = getSharedPreferences(TalkNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        val baseUrl = prefs.getString(TalkNotificationHelper.PREF_DAEMON_URL, "") ?: ""
        val token = prefs.getString(TalkNotificationHelper.PREF_DAEMON_TOKEN, "") ?: ""
        if (baseUrl.isBlank()) return@Thread
        val url = URL("${{baseUrl.trimEnd('/')}}/api/talk/channels/$channelId/messages")
        val conn = (url.openConnection() as HttpURLConnection).apply {{
          requestMethod = "GET"
          connectTimeout = 3500
          readTimeout = 3500
          if (token.isNotBlank()) setRequestProperty("X-FilePass-Token", token)
        }}
        val code = conn.responseCode
        val raw = if (code in 200..299) {{
          BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use {{ it.readText() }}
        }} else ""
        conn.disconnect()
        if (raw.isBlank()) return@Thread
        val arr = JSONArray(raw)
        handler.post {{
          messagesBox.removeAllViews()
          val start = (arr.length() - 35).coerceAtLeast(0)
          for (i in start until arr.length()) {{
            val obj = arr.optJSONObject(i) ?: continue
            val sender = obj.optString("sender", "TalkPass")
            val body = obj.optString("translated_body", "").ifBlank {{ obj.optString("body", "") }}
            if (body.isBlank()) continue
            val card = TextView(this@TalkBubbleActivity).apply {{
              text = "$sender: $body"
              setTextColor(Color.parseColor("#F8FAFC"))
              setBackgroundColor(Color.parseColor("#1E293B"))
              setPadding(18, 12, 18, 12)
              textSize = 13.5f
              val lp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
              )
              lp.bottomMargin = 10
              layoutParams = lp
            }}
            messagesBox.addView(card)
          }}
          messagesScroll.post {{ messagesScroll.fullScroll(ScrollView.FOCUS_DOWN) }}
        }}
      }} catch (_: Exception) {{}}
    }}.start()
  }}

  private fun sendMessageAsync(txt: String) {{
    Thread {{
      try {{
        val prefs = getSharedPreferences(TalkNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        val baseUrl = prefs.getString(TalkNotificationHelper.PREF_DAEMON_URL, "") ?: ""
        val token = prefs.getString(TalkNotificationHelper.PREF_DAEMON_TOKEN, "") ?: ""
        val sender = prefs.getString(TalkNotificationHelper.PREF_SELF_NAME, "Android") ?: "Android"
        if (baseUrl.isBlank()) return@Thread
        val url = URL("${{baseUrl.trimEnd('/')}}/api/talk/channels/$channelId/messages")
        val conn = (url.openConnection() as HttpURLConnection).apply {{
          requestMethod = "POST"
          doOutput = true
          connectTimeout = 4000
          readTimeout = 4000
          setRequestProperty("Content-Type", "application/json")
          if (token.isNotBlank()) setRequestProperty("X-FilePass-Token", token)
        }}
        val payload = JSONObject().apply {{
          put("sender", sender)
          put("kind", "text")
          put("body", txt)
        }}.toString()
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {{ it.write(payload) }}
        conn.responseCode
        conn.disconnect()
        fetchMessagesAsync()
      }} catch (_: Exception) {{}}
    }}.start()
  }}
}}
""",
        encoding="utf-8",
    )

    (pkg_dir / "TalkPushForegroundService.kt").write_text(
        f"""package {package_name}

import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

class TalkPushForegroundService : Service() {{
  @Volatile
  private var running = false
  private var worker: Thread? = null
  private val seenIds = LinkedHashSet<String>()
  private var lastSinceMs: Long = System.currentTimeMillis() - 5000L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {{
    if (intent?.action == ACTION_STOP) {{
      stopSelf()
      return START_NOT_STICKY
    }}
    TalkNotificationHelper.ensureChannels(this)
    val openIntent = Intent(this, MainActivity::class.java).apply {{
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }}
    val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
    val openPi = PendingIntent.getActivity(this, 1001, openIntent, piFlags)

    val notif = NotificationCompat.Builder(this, TalkNotificationHelper.CHANNEL_BG_SYNC)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle("SkillPass TalkPass")
      .setContentText("EU szuverén P2P & Vault értesítés aktív")
      .setContentIntent(openPi)
      .setOngoing(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()

    try {{
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {{
        startForeground(FG_NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      }} else {{
        startForeground(FG_NOTIF_ID, notif)
      }}
    }} catch (_: Throwable) {{
      stopSelf()
      return START_NOT_STICKY
    }}

    if (!running) {{
      running = true
      worker = Thread {{ pollLoop() }}.also {{ it.start() }}
    }}
    return START_NOT_STICKY
  }}

  override fun onTimeout(startId: Int, fgsType: Int) {{
    running = false
    worker?.interrupt()
    worker = null
    stopSelf()
  }}

  override fun onDestroy() {{
    running = false
    worker?.interrupt()
    worker = null
    super.onDestroy()
  }}

  private fun pollLoop() {{
    var tick = 0
    while (running) {{
      try {{
        val prefs = getSharedPreferences(TalkNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        val enabled = prefs.getBoolean(TalkNotificationHelper.PREF_BG_ENABLED, true)
        val baseUrl = prefs.getString(TalkNotificationHelper.PREF_DAEMON_URL, "") ?: ""
        val token = prefs.getString(TalkNotificationHelper.PREF_DAEMON_TOKEN, "") ?: ""
        if (!enabled || baseUrl.isBlank()) {{
          Thread.sleep(6000L)
          continue
        }}

        if (tick % 4 == 0) {{
          triggerSyncOnce(baseUrl, token)
        }}
        checkUnreadSummary(prefs, baseUrl, token)
        tick += 1
        Thread.sleep(6000L)
      }} catch (_: InterruptedException) {{
        break
      }} catch (_: Exception) {{
        try {{
          Thread.sleep(8000L)
        }} catch (_: InterruptedException) {{
          break
        }}
      }}
    }}
  }}

  private fun triggerSyncOnce(baseUrl: String, token: String) {{
    try {{
      val url = URL("${{baseUrl.trimEnd('/')}}/api/talk/sync")
      val conn = (url.openConnection() as HttpURLConnection).apply {{
        requestMethod = "POST"
        doOutput = true
        connectTimeout = 3500
        readTimeout = 3500
        if (token.isNotBlank()) setRequestProperty("X-FilePass-Token", token)
      }}
      conn.responseCode
      conn.disconnect()
    }} catch (_: Exception) {{}}
  }}

  private fun checkUnreadSummary(
    prefs: android.content.SharedPreferences,
    baseUrl: String,
    token: String
  ) {{
    val url = URL("${{baseUrl.trimEnd('/')}}/api/talk/unread-summary?since_ms=$lastSinceMs")
    val conn = (url.openConnection() as HttpURLConnection).apply {{
      requestMethod = "GET"
      connectTimeout = 3500
      readTimeout = 3500
      if (token.isNotBlank()) setRequestProperty("X-FilePass-Token", token)
    }}
    if (conn.responseCode !in 200..299) {{
      conn.disconnect()
      return
    }}
    val raw = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use {{ it.readText() }}
    conn.disconnect()
    val json = JSONObject(raw)
    val selfName = json.optString("self_display_name", "").trim()
    if (selfName.isNotEmpty()) {{
      prefs.edit().putString(TalkNotificationHelper.PREF_SELF_NAME, selfName).apply()
    }}
    val localNodeId = json.optString("local_node_id", "").trim()
    val talkPrefs = json.optJSONObject("prefs")
    val notifyEnabled = talkPrefs?.optBoolean("notify_enabled", true) ?: true
    val bubbleEnabled = talkPrefs?.optBoolean("bubble_enabled", false) ?: false
    val dnd = talkPrefs?.optBoolean("notify_dnd", false) ?: false
    val scope = talkPrefs?.optString("notify_scope", "all") ?: "all"
    val preview = talkPrefs?.optString("notify_preview", "sender_and_body") ?: "sender_and_body"
    val sound = talkPrefs?.optBoolean("notify_sound", true) ?: true
    if (!notifyEnabled || dnd || scope == "none") {{
      lastSinceMs = json.optLong("server_time_ms", System.currentTimeMillis())
      return
    }}

    val chMap = HashMap<String, JSONObject>()
    val chArr = json.optJSONArray("channels")
    if (chArr != null) {{
      for (i in 0 until chArr.length()) {{
        val c = chArr.optJSONObject(i) ?: continue
        chMap[c.optString("id", "")] = c
      }}
    }}

    val msgs = json.optJSONArray("recent_messages")
    if (msgs != null) {{
      for (i in 0 until msgs.length()) {{
        val m = msgs.optJSONObject(i) ?: continue
        val mid = m.optString("id", "")
        if (mid.isBlank() || seenIds.contains(mid)) continue
        seenIds.add(mid)
        if (seenIds.size > 1500) {{
          val first = seenIds.iterator().next()
          seenIds.remove(first)
        }}
        val senderDev = m.optString("sender_device_id", "").trim()
        if (localNodeId.isNotEmpty() && senderDev == localNodeId) continue
        val delivery = m.optString("delivery_status", "").trim().lowercase()
        if (delivery == "local") continue

        val chId = m.optString("channel_id", "chn_general")
        val chObj = chMap[chId]
        val chName = chObj?.optString("name", "TalkPass") ?: "TalkPass"
        val chType = chObj?.optString("target_type", "room") ?: "room"
        val bodyRaw = m.optString("translated_body", "").ifBlank {{ m.optString("body", "") }}
        if (scope == "direct_mentions") {{
          val isDm = chType.startsWith("dm_") || chType == "direct"
          val mentionsSelf = bodyRaw.contains("@all", ignoreCase = true) ||
            (selfName.length >= 2 && bodyRaw.contains("@$selfName", ignoreCase = true))
          if (!isDm && !mentionsSelf) continue
        }}

        val senderLabel = when (preview) {{
          "hidden" -> "SkillPass TalkPass"
          else -> m.optString("sender", "TalkPass")
        }}
        val bodyLabel = when (preview) {{
          "hidden" -> "Új titkosított üzenet érkezett"
          "sender_only" -> "Új üzenet (#$chName)"
          else -> bodyRaw.ifBlank {{ "Új üzenet" }}.take(140)
        }}

        TalkNotificationHelper.showIncomingMessageNotification(
          context = this,
          channelId = chId,
          channelName = chName,
          senderName = senderLabel,
          body = bodyLabel,
          bubbleEnabled = bubbleEnabled,
          soundEnabled = sound
        )
      }}
    }}
    lastSinceMs = json.optLong("server_time_ms", System.currentTimeMillis())
  }}

  companion object {{
    const val FG_NOTIF_ID = 21901
    const val ACTION_STOP = "space.skillpass.desktop.STOP_TALK_PUSH"
  }}
}}
""",
        encoding="utf-8",
    )


def patch_main_activity(main_act_path: Path) -> None:
    text = main_act_path.read_text(encoding="utf-8")
    if "pendingTalkChannelId" in text:
        return

    text = text.replace(
        "private var pendingCopyPassPayload: String? = null",
        "private var pendingCopyPassPayload: String? = null\n  private var pendingTalkChannelId: String? = null",
        1,
    )

    talk_dispatch_method = """
  private fun deliverTalkChannelExtra(incoming: Intent?) {
    val ch = incoming?.getStringExtra(TalkNotificationHelper.EXTRA_CHANNEL_ID)?.trim()
    if (!ch.isNullOrEmpty()) {
      pendingTalkChannelId = ch
      val quoted = JSONObject.quote(ch)
      mainHandler.post {
        try {
          activeWebView?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('skillpass:open-talk-channel', { detail: { channelId: $quoted } }))",
            null
          )
        } catch (_: Exception) {}
      }
    }
  }
"""
    text = text.replace(
        "private fun handleIncomingAuthIntent(incoming: Intent?)",
        talk_dispatch_method + "\n  private fun handleIncomingAuthIntent(incoming: Intent?)",
        1,
    )

    text = text.replace(
        "private fun handleIncomingAuthIntent(incoming: Intent?) {\n    val act = incoming?.action",
        "private fun handleIncomingAuthIntent(incoming: Intent?) {\n    deliverTalkChannelExtra(incoming)\n    val act = incoming?.action",
        1,
    )
    if "deliverTalkChannelExtra(incoming)" not in text:
        text = re.sub(
            r"(private fun handleIncomingAuthIntent\(incoming: Intent\?\)\s*\{\s*)",
            r"\1\n    deliverTalkChannelExtra(incoming)\n    ",
            text,
            count=1,
        )

    bridge_methods = """
    @JavascriptInterface
    fun requestNotificationPermission(): Boolean {
      TalkNotificationHelper.ensureChannels(activity)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val granted = ContextCompat.checkSelfPermission(
          activity,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
          activity.runOnUiThread {
            ActivityCompat.requestPermissions(
              activity,
              arrayOf(Manifest.permission.POST_NOTIFICATIONS),
              1002
            )
          }
          return false
        }
      }
      return TalkNotificationHelper.areNotificationsGranted(activity)
    }

    @JavascriptInterface
    fun getNotificationPermissionStatus(): String {
      val obj = JSONObject()
      val granted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ContextCompat.checkSelfPermission(
          activity,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
      } else {
        TalkNotificationHelper.areNotificationsGranted(activity)
      }
      val prefs = activity.getSharedPreferences(TalkNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
      obj.put("supported", true)
      obj.put("granted", granted)
      obj.put("bubbles_enabled", TalkNotificationHelper.areBubblesEnabled(activity))
      obj.put("bg_service_active", prefs.getBoolean(TalkNotificationHelper.PREF_BG_ENABLED, true))
      obj.put("sdk_int", Build.VERSION.SDK_INT)
      return obj.toString()
    }

    @JavascriptInterface
    fun openBubbleSettings(): Boolean {
      return TalkNotificationHelper.openSystemBubbleSettings(activity)
    }

    @JavascriptInterface
    fun registerDaemonForTalkPush(daemonUrl: String, token: String, bgEnabled: Boolean): Boolean {
      return try {
        val prefs = activity.getSharedPreferences(TalkNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
          .putString(TalkNotificationHelper.PREF_DAEMON_URL, daemonUrl)
          .putString(TalkNotificationHelper.PREF_DAEMON_TOKEN, token)
          .putBoolean(TalkNotificationHelper.PREF_BG_ENABLED, bgEnabled)
          .apply()
        val svcIntent = Intent(activity, TalkPushForegroundService::class.java)
        val canStartFg = bgEnabled && daemonUrl.isNotBlank() && TalkNotificationHelper.areNotificationsGranted(activity)
        if (canStartFg) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            activity.startForegroundService(svcIntent)
          } else {
            activity.startService(svcIntent)
          }
        } else {
          activity.stopService(svcIntent)
        }
        canStartFg
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun showTalkNotification(payloadJson: String): Boolean {
      return try {
        val obj = JSONObject(payloadJson)
        TalkNotificationHelper.showIncomingMessageNotification(
          context = activity,
          channelId = obj.optString("channelId", "chn_general"),
          channelName = obj.optString("channelName", "TalkPass"),
          senderName = obj.optString("senderName", "TalkPass"),
          body = obj.optString("body", ""),
          bubbleEnabled = obj.optBoolean("bubbleEnabled", false),
          soundEnabled = obj.optBoolean("soundEnabled", true)
        )
        true
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun consumePendingTalkChannel(): String {
      val v = activity.pendingTalkChannelId ?: ""
      activity.pendingTalkChannelId = null
      return v
    }
"""
    anchor = "fun consumePendingCopyPass(): String"
    idx = text.find(anchor)
    if idx < 0:
        raise RuntimeError("Could not find consumePendingCopyPass() anchor in MainActivity.kt")
    end_brace = text.find("}", idx)
    # Find closing brace of consumePendingCopyPass block
    brace_depth = 0
    started = False
    insert_at = -1
    for i in range(idx, len(text)):
        ch = text[i]
        if ch == "{":
            brace_depth += 1
            started = True
        elif ch == "}":
            brace_depth -= 1
            if started and brace_depth == 0:
                insert_at = i + 1
                break
    if insert_at < 0:
        raise RuntimeError("Malformed consumePendingCopyPass() in MainActivity.kt")
    text = text[:insert_at] + "\n" + bridge_methods + text[insert_at:]
    main_act_path.write_text(text, encoding="utf-8")


def patch_android_project(android_dir: Path) -> None:
    manifest = android_dir / "app" / "src" / "main" / "AndroidManifest.xml"
    if not manifest.exists():
        raise FileNotFoundError(f"AndroidManifest.xml not found at {manifest}")
    patch_manifest(manifest)
    patch_gradle(android_dir / "app" / "build.gradle.kts")

    java_root = android_dir / "app" / "src" / "main" / "java"
    activities = list(java_root.rglob("MainActivity.kt"))
    if not activities:
        raise FileNotFoundError("MainActivity.kt not found under android project")
    main_act = activities[0]
    pkg_line = next(
        (
            line.strip()
            for line in main_act.read_text(encoding="utf-8").splitlines()
            if line.strip().startswith("package ")
        ),
        "package space.skillpass.desktop",
    )
    pkg_name = pkg_line.removeprefix("package ").strip()
    write_kotlin_helpers(main_act.parent, pkg_name)
    patch_main_activity(main_act)


def main() -> None:
    parser = argparse.ArgumentParser(description="Patch Android project with TalkPass Bubbles & EU Foreground Push")
    parser.add_argument(
        "--android-dir",
        default="src-tauri/gen/android",
        help="Path to Tauri gen/android directory (default: src-tauri/gen/android)",
    )
    args = parser.parse_args()
    patch_android_project(Path(args.android_dir))
    print(f"Patched Android TalkPass Bubbles & EU Push in {args.android_dir}")


if __name__ == "__main__":
    main()
