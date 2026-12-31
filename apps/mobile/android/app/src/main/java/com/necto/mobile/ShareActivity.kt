package com.necto.mobile

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.widget.Toast

/** Transparent share target for ACTION_SEND / ACTION_SEND_MULTIPLE. */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            handle(intent)
        } catch (error: Throwable) {
            toast("分享失败，请稍后重试。")
            finish()
        }
    }

    private fun handle(intent: Intent) {
        val action = intent.action
        if (action == Intent.ACTION_SEND) {
            val uris = urisFrom(intent)
            if (uris.isNotEmpty()) {
                copyFiles(uris, intent.type)
                return
            }
            val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            if (!text.isNullOrEmpty()) {
                ShareInbox.enqueueText(applicationContext, text)
                toast("已加入待发送队列。")
                openApp()
                return
            }
            toast("没有可发送的内容。")
            finish()
            return
        }
        if (action == Intent.ACTION_SEND_MULTIPLE) {
            val uris = urisFrom(intent)
            if (uris.isNotEmpty()) {
                copyFiles(uris, intent.type)
                return
            }
            toast("没有可发送的内容。")
            finish()
            return
        }
        finish()
    }

    private fun urisFrom(intent: Intent): List<Uri> {
        val clipData = intent.clipData
        if (clipData != null && clipData.itemCount > 0) {
            val list = mutableListOf<Uri>()
            for (i in 0 until clipData.itemCount) clipData.getItemAt(i).uri?.let { list.add(it) }
            if (list.isNotEmpty()) return list
        }
        @Suppress("DEPRECATION")
        val single = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        if (single != null) return listOf(single)
        @Suppress("DEPRECATION")
        val multiple = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
        return multiple ?: emptyList()
    }

    private fun copyFiles(uris: List<Uri>, mime: String?) {
        if (!ShareInbox.isReady(applicationContext)) {
            // Nothing is paired to receive the file. Open Necto and let its
            // UI show the pairing prompt instead of queueing an unseen file.
            ShareInbox.markPairingPrompt(applicationContext)
            openApp()
            return
        }
        toast("正在准备分享内容，请稍候…")
        Thread {
            var copied = 0
            try {
                for (uri in uris) {
                    val resolver = contentResolver
                    val name = displayName(uri) ?: uri.lastPathSegment ?: "shared-file"
                    val type = resolver.getType(uri) ?: mime
                    val input = resolver.openInputStream(uri)
                    if (input == null) {
                        runOnUiThread { toast("无法读取所选文件。") }
                        continue
                    }
                    ShareInbox.enqueueFile(applicationContext, name, type, input)
                    copied++
                }
            } catch (error: Throwable) {
                // copyFiles runs on a worker thread; Toast needs a Looper.
                runOnUiThread { toast("分享失败，请稍后重试。") }
            }
            runOnUiThread {
                if (copied > 0) {
                    toast(if (copied == 1) "已加入待发送队列。" else "已加入待发送队列（$copied 个文件）。")
                    openApp()
                } else {
                    finish()
                }
            }
        }.start()
    }

    private fun displayName(uri: Uri): String? {
        return try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun openApp() {
        val launch = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        startActivity(launch)
        finish()
    }

    private fun toast(message: String) {
        Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
    }
}
