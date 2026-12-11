package com.ironicxsoft.qrmenu.host

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.text.InputFilter
import android.text.InputType
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.ironicxsoft.qrmenu.server.Qr
import java.io.File
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * The server phone's screen: a native "Server" tab (spec Section 8: on/off, IP address,
 * connected devices, battery and Wi-Fi warnings, phone setup, backups, Bluetooth printers)
 * and the Admin / Kitchen / Cashier web screens of this same server (single-device mode).
 */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var tr: Tr
    private val ui = Handler(Looper.getMainLooper())
    private val bg = Executors.newSingleThreadExecutor()

    private lateinit var content: FrameLayout
    private lateinit var serverPage: ScrollView
    private val tabButtons = LinkedHashMap<String, Button>()
    private val webViews = HashMap<String, WebView>()
    private var currentTab = TAB_SERVER
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    // Server tab views that change
    private lateinit var statusTitle: TextView
    private lateinit var statusDetail: TextView
    private lateinit var startStop: Button
    private lateinit var warningsBox: LinearLayout
    private lateinit var addressText: TextView
    private lateinit var otherAddresses: TextView
    private lateinit var qrImage: ImageView
    private lateinit var devicesText: TextView
    private lateinit var staffText: TextView
    private lateinit var checklistBox: LinearLayout
    private lateinit var backupsText: TextView
    private lateinit var printersBox: LinearLayout
    private lateinit var footer: TextView
    private var qrFor: String? = null
    private var resumed = false

    private val refresher = object : Runnable {
        override fun run() {
            refresh()
            if (resumed) ui.postDelayed(this, 2000)
        }
    }
    private val serviceListener: () -> Unit = { ui.post { refresh() } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        tr = Tr(prefs.lang)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        savedInstanceState?.getString("tab")?.let { currentTab = it }
        buildUi()
        if (prefs.serverWanted && ServerService.instance == null) ServerService.start(this)
        if (!prefs.firstRunDone) ui.post { firstRun() }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("tab", currentTab)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        ServerService.addListener(serviceListener)
        ui.removeCallbacks(refresher)
        ui.post(refresher)
    }

    override fun onPause() {
        resumed = false
        ServerService.removeListener(serviceListener)
        ui.removeCallbacks(refresher)
        super.onPause()
    }

    override fun onDestroy() {
        for (w in webViews.values) {
            content.removeView(w)
            w.destroy()
        }
        webViews.clear()
        bg.shutdown()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val web = webViews[currentTab]
        when {
            currentTab != TAB_SERVER && web != null && web.canGoBack() -> web.goBack()
            currentTab != TAB_SERVER -> selectTab(TAB_SERVER)
            // the server keeps running in its service; just leave the screen
            else -> moveTaskToBack(true)
        }
    }

    // ---------------- layout helpers ----------------

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).roundToInt()

    private fun text(s: String = "", size: Float = 15f, bold: Boolean = false, color: Int = INK): TextView = TextView(this).apply {
        text = s
        textSize = size
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setLineSpacing(0f, 1.15f)
        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
    }

    private fun button(label: String, primary: Boolean = false, onClick: () -> Unit): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 15f
        setTextColor(if (primary) Color.WHITE else INK)
        background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(if (primary) BRAND else Color.WHITE)
            setStroke(dp(1), if (primary) BRAND else LINE)
        }
        minHeight = dp(44)
        setPadding(dp(14), 0, dp(14), 0)
        setOnClickListener { onClick() }
    }

    private fun card(title: String? = null): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(14), dp(16), dp(14))
        background = GradientDrawable().apply {
            cornerRadius = dp(16).toFloat()
            setColor(Color.WHITE)
            setStroke(dp(1), LINE)
        }
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(12) }
        if (title != null) addView(text(title, 17f, bold = true))
    }

    private fun gap(h: Int = 8): View = View(this).apply { layoutParams = LinearLayout.LayoutParams(1, dp(h)) }

    private fun row(vararg views: View): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        for (v in views) addView(v)
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    // ---------------- screen ----------------

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(BACKGROUND)
            layoutDirection = if (tr.lang == "ur") View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
        }
        val tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(DARK)
            setPadding(dp(4), dp(4), dp(4), dp(4))
        }
        for ((key, label) in listOf(TAB_SERVER to "tab_server", TAB_ADMIN to "tab_admin", TAB_KITCHEN to "tab_kitchen", TAB_CASHIER to "tab_cashier")) {
            val b = Button(this).apply {
                text = tr(label)
                isAllCaps = false
                textSize = 14f
                setOnClickListener { selectTab(key) }
            }
            tabButtons[key] = b
            tabBar.addView(b, LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(4) })
        }
        val lang = Button(this).apply {
            text = tr("lang_other")
            isAllCaps = false
            textSize = 14f
            setTextColor(Color.WHITE)
            background = null
            setOnClickListener {
                prefs.lang = if (tr.lang == "ur") "en" else "ur"
                recreate()
            }
        }
        tabBar.addView(lang, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)))
        content = FrameLayout(this)
        serverPage = buildServerPage()
        content.addView(serverPage, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(tabBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        // Android 15 draws apps edge to edge: keep clear of the status/navigation bars and the keyboard
        if (Build.VERSION.SDK_INT >= 35) {
            root.setOnApplyWindowInsetsListener { v, insets ->
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
        }
        selectTab(currentTab)
    }

    private fun selectTab(tab: String) {
        currentTab = tab
        for ((key, b) in tabButtons) {
            val on = key == tab
            b.setTextColor(if (on) Color.WHITE else 0xFFD6D3D1.toInt())
            b.background = GradientDrawable().apply {
                cornerRadius = dp(10).toFloat()
                setColor(if (on) BRAND else DARK)
            }
        }
        if (tab != TAB_SERVER) webFor(tab)
        serverPage.visibility = if (tab == TAB_SERVER) View.VISIBLE else View.GONE
        for ((key, w) in webViews) w.visibility = if (key == tab) View.VISIBLE else View.GONE
        if (tab == TAB_SERVER) refresh()
    }

    private fun urlFor(tab: String) = "http://127.0.0.1:${ServerService.PORT}/$tab"

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun webFor(tab: String): WebView = webViews.getOrPut(tab) {
        WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            // the kitchen beep must sound without a tap (this is the restaurant's own device)
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportZoom(false)
            settings.textZoom = 100
            webViewClient = HostWebClient(tab)
            webChromeClient = HostChromeClient()
            addJavascriptInterface(NativeBridge(this@MainActivity), "QRMenuNative")
            content.addView(this, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            loadUrl(urlFor(tab))
        }
    }

    private inner class HostWebClient(private val tab: String) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val host = request.url.host
            if (host == "127.0.0.1" || host == "localhost") return false
            try {
                startActivity(Intent(Intent.ACTION_VIEW, request.url))
            } catch (_: Exception) {
                // nothing can open it (offline anyway)
            }
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            // the server is still starting (or stopped): show a note and try again
            val html = "<html><body style='font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;color:#57534e'>" +
                "<p>${tr("waiting")}</p></body></html>"
            view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
            ui.postDelayed({ if (webViews[tab] === view) view.loadUrl(urlFor(tab)) }, 2000)
        }

        override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
            // the page's process died (low memory): drop this WebView, never the whole app
            webViews.remove(tab)
            content.removeView(view)
            view.destroy()
            if (currentTab == tab) selectTab(tab)
            return true
        }
    }

    private inner class HostChromeClient : WebChromeClient() {
        override fun onShowFileChooser(webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            val accept = params.acceptTypes.orEmpty().filter { it.isNotBlank() }
            val type = if (accept.isNotEmpty() && accept.all { it.startsWith("image/") }) "image/*" else "*/*"
            val pick = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type)
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            return try {
                startActivityForResult(Intent.createChooser(pick, null), REQ_WEB_FILE)
                true
            } catch (_: Exception) {
                fileCallback = null
                false
            }
        }
    }

    // ---------------- Server tab ----------------

    private fun buildServerPage(): ScrollView {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(14), dp(14), dp(24))
        }

        // on/off
        val status = card()
        statusTitle = text(size = 22f, bold = true)
        statusDetail = text(size = 14f, color = MUTED)
        startStop = button(tr("start"), primary = true) { toggleServer() }
        status.addView(statusTitle)
        status.addView(statusDetail)
        status.addView(gap(10))
        status.addView(startStop, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        col.addView(status)

        // warnings (battery, IP, Wi-Fi, battery optimization)
        warningsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        col.addView(warningsBox)

        // address + QR
        val address = card(tr("address_title"))
        addressText = text(size = 20f, bold = true, color = BRAND).apply { setTextIsSelectable(true) }
        otherAddresses = text(size = 13f, color = MUTED)
        qrImage = ImageView(this).apply { adjustViewBounds = true }
        address.addView(addressText)
        address.addView(otherAddresses)
        address.addView(qrImage, LinearLayout.LayoutParams(dp(190), dp(190)).apply { topMargin = dp(8) })
        address.addView(text(tr("address_hint"), 13f, color = MUTED))
        col.addView(address)

        // connected devices
        val devices = card(tr("devices_title"))
        devicesText = text(size = 15f)
        staffText = text(size = 13f, color = MUTED)
        devices.addView(devicesText)
        devices.addView(staffText)
        col.addView(devices)

        // phone setup checklist (rules 3 + 4)
        val setup = card(tr("setup_title"))
        setup.addView(text(tr("setup_hint", "brand" to PhoneSetup.brand), 13f, color = MUTED))
        checklistBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        setup.addView(checklistBox)
        col.addView(setup)

        // backups
        val backups = card(tr("backups_title"))
        backupsText = text(size = 15f)
        backups.addView(backupsText)
        backups.addView(text(tr("backups_hint"), 13f, color = MUTED))
        backups.addView(gap())
        backups.addView(button(tr("backup_now")) { backupNow() })
        backups.addView(gap(6))
        backups.addView(button(tr("backup_share"), primary = true) { askOwnerPin { shareBackup() } })
        backups.addView(gap(6))
        backups.addView(button(tr("backup_restore")) { askOwnerPin { pickRestoreFile() } })
        col.addView(backups)

        // Bluetooth printers
        val printers = card(tr("printers_title"))
        printers.addView(text(tr("printers_hint"), 13f, color = MUTED))
        printersBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        printers.addView(printersBox)
        printers.addView(gap(6))
        printers.addView(button(tr("bt_settings")) { PhoneSetup.openBluetoothSettings(this) })
        col.addView(printers)

        footer = text(size = 12f, color = MUTED)
        col.addView(footer)

        return ScrollView(this).apply {
            isFillViewport = true
            addView(col)
        }
    }

    private fun refresh() {
        if (bg.isShutdown) return
        val svc = ServerService.instance
        bg.execute {
            val snap = try {
                svc?.snapshot()
            } catch (e: Exception) {
                Log.w(ServerService.TAG, "snapshot: $e")
                null
            }
            ui.post { if (!isDestroyed) render(snap) }
        }
    }

    private fun render(s: ServerService.Snapshot?) {
        val state = s?.state ?: ServerService.State.STOPPED
        when (state) {
            ServerService.State.RUNNING -> {
                statusTitle.text = "✓ " + tr("running")
                statusTitle.setTextColor(GREEN)
                statusDetail.text = tr("running_detail", "port" to ServerService.PORT)
            }
            ServerService.State.STARTING -> {
                statusTitle.text = tr("starting")
                statusTitle.setTextColor(AMBER)
                statusDetail.text = s?.error ?: ""
            }
            ServerService.State.FAILED -> {
                statusTitle.text = "✗ " + tr("failed")
                statusTitle.setTextColor(RED)
                statusDetail.text = s?.error ?: ""
            }
            ServerService.State.STOPPED -> {
                statusTitle.text = tr("stopped")
                statusTitle.setTextColor(RED)
                statusDetail.text = ""
            }
        }
        val on = state == ServerService.State.RUNNING || state == ServerService.State.STARTING
        startStop.text = if (on) tr("stop") else tr("start")
        startStop.setTextColor(if (on) INK else Color.WHITE)
        startStop.background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(if (on) Color.WHITE else BRAND)
            setStroke(dp(1), if (on) LINE else BRAND)
        }

        // addresses
        val ips = s?.ips ?: Network.lanAddresses()
        val url = ips.firstOrNull()?.let { "http://$it:${ServerService.PORT}" }
        addressText.text = url ?: tr("no_network")
        otherAddresses.text = if (ips.size > 1) tr("other_addresses", "list" to ips.drop(1).joinToString(", ")) else ""
        otherAddresses.visibility = if (ips.size > 1) View.VISIBLE else View.GONE
        if (url != qrFor) {
            qrFor = url
            if (url == null) {
                qrImage.setImageDrawable(null)
            } else {
                val png = Qr.png("$url/", 8, 2)
                qrImage.setImageBitmap(BitmapFactory.decodeByteArray(png, 0, png.size))
            }
        }
        qrImage.visibility = if (url == null) View.GONE else View.VISIBLE

        // warnings
        warningsBox.removeAllViews()
        val host = s?.host
        if (s?.testApi == true) warningsBox.addView(warning(tr("test_api_on")))
        if (host?.get("battery_low") == true) warningsBox.addView(warning(tr("warn_battery", "pct" to host["battery_pct"])))
        if (host?.get("ip_changed") == true) {
            val w = warning(tr("warn_ip", "old" to host["previous_ip"], "ip" to ips.firstOrNull()))
            w.addView(gap(6))
            w.addView(button(tr("ip_ok")) { ServerService.instance?.acceptCurrentIp(); refresh() })
            warningsBox.addView(w)
        }
        if (ips.isEmpty()) warningsBox.addView(warning(tr("no_network")))
        if (!PhoneSetup.ignoringBatteryOptimizations(this)) warningsBox.addView(warning(tr("warn_battery_opt")))
        if (!notificationsAllowed()) warningsBox.addView(warning(tr("warn_notifications")))

        // devices
        devicesText.text = tr("devices_line", "staff" to (s?.staff?.size ?: 0), "customers" to (s?.customers ?: 0))
        staffText.text = s?.staff?.joinToString("\n") ?: ""
        staffText.visibility = if (s?.staff.isNullOrEmpty()) View.GONE else View.VISIBLE

        renderChecklist()

        // backups
        val list = s?.backups.orEmpty()
        backupsText.text = if (list.isEmpty()) {
            tr("backups_none")
        } else {
            val newest = list.first()["created_at"] as? Long
            tr("backups_line", "count" to list.size, "when" to (newest?.let { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(it)) } ?: "-"))
        }

        renderPrinters()

        footer.text = tr("version", "v" to BuildConfig.VERSION_NAME, "dir" to File(filesDir, "qrmenu").absolutePath)
    }

    private fun warning(msg: String): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(14), dp(12), dp(14), dp(12))
        background = GradientDrawable().apply {
            cornerRadius = dp(14).toFloat()
            setColor(0xFFFEF2F2.toInt())
            setStroke(dp(1), 0xFFFCA5A5.toInt())
        }
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(12) }
        addView(text("⚠ $msg", 15f, bold = true, color = 0xFF991B1B.toInt()))
    }

    private fun notificationsAllowed(): Boolean = getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != false

    private fun renderChecklist() {
        checklistBox.removeAllViews()
        fun auto(label: String, ok: Boolean, action: String, onClick: () -> Unit) {
            val mark = text(if (ok) "✓" else "○", 18f, bold = true, color = if (ok) GREEN else AMBER).apply { minWidth = dp(28) }
            val lbl = text(label, 14f).apply { layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f) }
            val r = row(mark, lbl)
            if (!ok) r.addView(button(action) { onClick() })
            r.setPadding(0, dp(6), 0, dp(6))
            checklistBox.addView(r)
        }
        fun manual(key: String, label: String, action: String? = null, onClick: (() -> Unit)? = null) {
            val box = CheckBox(this).apply {
                isChecked = prefs.checkDone(key)
                setOnCheckedChangeListener { _, v -> prefs.setCheckDone(key, v) }
            }
            val lbl = text(label, 14f).apply { layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f) }
            val r = row(box, lbl)
            if (action != null && onClick != null) r.addView(button(action) { onClick() })
            r.setPadding(0, dp(4), 0, dp(4))
            checklistBox.addView(r)
        }
        auto(tr("check_battery_opt"), PhoneSetup.ignoringBatteryOptimizations(this), tr("allow")) { PhoneSetup.askBatteryExemption(this) }
        auto(tr("check_notifications"), notificationsAllowed(), tr("allow")) { askNotificationPermission() }
        if (Build.VERSION.SDK_INT >= 31) auto(tr("check_bluetooth"), AndroidPlatform.hasBluetoothPermission(this), tr("allow")) { askBluetoothPermission() }
        if (PhoneSetup.hasAutostartSetting) manual("autostart", tr("check_autostart"), tr("open")) { PhoneSetup.openAutostart(this) }
        manual("no_restrictions", tr("check_no_restrictions"), tr("open")) { PhoneSetup.openAppDetails(this) }
        manual("lock_recents", tr("check_lock_recents"))
        manual("unlock", tr("check_unlock"))
        manual("charger", tr("check_charger"))
    }

    private fun renderPrinters() {
        printersBox.removeAllViews()
        if (!AndroidPlatform.hasBluetoothPermission(this)) {
            printersBox.addView(row(text(tr("printers_permission"), 14f).apply { layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f) }, button(tr("allow")) { askBluetoothPermission() }))
            return
        }
        val devices = AndroidPlatform.pairedDevices(this)
        if (devices.isEmpty()) {
            printersBox.addView(text(tr("printers_none"), 14f, color = MUTED))
            return
        }
        for ((name, address) in devices) {
            val label = text("$name\n$address", 14f).apply { layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f) }
            val r = row(label, button(tr("copy")) {
                getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Bluetooth printer", address))
                toast(tr("copied", "text" to address))
            })
            r.setPadding(0, dp(6), 0, dp(6))
            printersBox.addView(r)
        }
    }

    // ---------------- actions ----------------

    private fun toggleServer() {
        val st = ServerService.instance?.state
        if (st == ServerService.State.RUNNING || st == ServerService.State.STARTING) {
            AlertDialog.Builder(this)
                .setMessage(tr("stop_confirm"))
                .setNegativeButton(tr("cancel"), null)
                .setPositiveButton(tr("stop")) { _, _ ->
                    prefs.serverWanted = false
                    ServerService.stop(this)
                    ui.postDelayed({ refresh() }, 300)
                }
                .show()
        } else {
            prefs.serverWanted = true
            ServerService.start(this)
            ui.postDelayed({ refresh() }, 300)
        }
    }

    private fun firstRun() {
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.app_name))
            .setMessage(tr("first_run"))
            .setCancelable(false)
            .setPositiveButton(tr("continue")) { _, _ ->
                prefs.firstRunDone = true
                val wanted = ArrayList<String>()
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) wanted.add(Manifest.permission.POST_NOTIFICATIONS)
                if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) wanted.add(Manifest.permission.BLUETOOTH_CONNECT)
                if (wanted.isEmpty()) afterFirstPermissions() else requestPermissions(wanted.toTypedArray(), REQ_FIRST_RUN)
            }
            .show()
    }

    private fun afterFirstPermissions() {
        PhoneSetup.askBatteryExemption(this)
        // the web setup wizard (restaurant name, Owner PIN, tables) opens from Admin
        selectTab(TAB_ADMIN)
    }

    private fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS).not() && prefs.checkDone("asked_notifications")
        ) {
            PhoneSetup.openNotificationSettings(this)
        } else if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            prefs.setCheckDone("asked_notifications", true)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_PERMISSION)
        } else {
            PhoneSetup.openNotificationSettings(this)
        }
    }

    fun askBluetoothPermission() {
        if (Build.VERSION.SDK_INT < 31) return
        if (checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED) return
        if (prefs.checkDone("asked_bluetooth") && !shouldShowRequestPermissionRationale(Manifest.permission.BLUETOOTH_CONNECT)) {
            // "don't ask again": only the app settings can change it now
            PhoneSetup.openAppDetails(this)
            return
        }
        prefs.setCheckDone("asked_bluetooth", true)
        requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), REQ_PERMISSION)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_FIRST_RUN) afterFirstPermissions()
        refresh()
    }

    private fun askOwnerPin(then: () -> Unit) {
        val svc = ServerService.instance
        if (svc?.server == null) {
            toast(tr("server_not_running"))
            return
        }
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            filters = arrayOf(InputFilter.LengthFilter(8))
            hint = "••••"
        }
        val box = FrameLayout(this).apply {
            setPadding(dp(20), dp(8), dp(20), 0)
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle(tr("owner_pin"))
            .setView(box)
            .setNegativeButton(tr("cancel"), null)
            .setPositiveButton(tr("ok")) { _, _ ->
                val pin = input.text.toString()
                bg.execute {
                    val ok = try {
                        svc.verifyOwnerPin(pin)
                    } catch (_: Exception) {
                        false
                    }
                    ui.post { if (ok) then() else toast(tr("wrong_pin")) }
                }
            }
            .show()
    }

    private fun backupNow() {
        val svc = ServerService.instance ?: return toast(tr("server_not_running"))
        bg.execute {
            val msg = try {
                tr("backup_made", "name" to svc.backupNow())
            } catch (e: Exception) {
                tr("error", "msg" to e.message)
            }
            ui.post {
                toast(msg)
                refresh()
            }
        }
    }

    /** a fresh backup, then the Android share sheet (WhatsApp, Google Drive...) */
    private fun shareBackup() {
        val svc = ServerService.instance ?: return toast(tr("server_not_running"))
        bg.execute {
            try {
                val name = svc.backupNow()
                ui.post { share(ShareProvider.uriFor(this, "backups", name), name) }
            } catch (e: Exception) {
                ui.post { toast(tr("error", "msg" to e.message)) }
            }
        }
    }

    private fun share(uri: Uri, name: String) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = ShareProvider.mimeOf(name)
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, name)
            putExtra(Intent.EXTRA_TITLE, name)
            clipData = ClipData.newRawUri(name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            startActivity(Intent.createChooser(send, name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        } catch (e: Exception) {
            toast(tr("error", "msg" to e.message))
        }
    }

    private fun pickRestoreFile() {
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        try {
            startActivityForResult(pick, REQ_RESTORE)
        } catch (e: Exception) {
            toast(tr("error", "msg" to e.message))
        }
    }

    private fun displayName(uri: Uri): String = try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    } catch (_: Exception) {
        null
    } ?: (uri.lastPathSegment ?: "backup")

    private fun restoreFrom(uri: Uri) {
        val name = displayName(uri)
        AlertDialog.Builder(this)
            .setMessage(tr("restore_confirm", "name" to name))
            .setNegativeButton(tr("cancel"), null)
            .setPositiveButton(tr("restore")) { _, _ ->
                val svc = ServerService.instance ?: return@setPositiveButton toast(tr("server_not_running"))
                bg.execute {
                    val tmp = File(cacheDir, "restore-${System.currentTimeMillis()}.qrbackup")
                    val msg = try {
                        contentResolver.openInputStream(uri)?.use { input -> tmp.outputStream().use { input.copyTo(it) } }
                            ?: throw IllegalStateException("cannot read $name")
                        val r = svc.restore(tmp)
                        val counts = (r["restored"] as? Map<*, *>)?.get("counts") as? Map<*, *>
                        tr("restore_done", "items" to (counts?.get("items") ?: "?"), "orders" to (counts?.get("orders") ?: "?"))
                    } catch (e: Exception) {
                        tr("error", "msg" to e.message)
                    } finally {
                        tmp.delete()
                    }
                    ui.post {
                        AlertDialog.Builder(this).setMessage(msg).setPositiveButton(tr("ok"), null).show()
                        for (w in webViews.values) w.reload()
                        refresh()
                    }
                }
            }
            .show()
    }

    /** NativeBridge.saveFile: keep a copy, put it in Downloads (Android 10+) and offer to share it */
    fun saveExport(name: String, mime: String, base64: String): String {
        val safe = name.replace(Regex("[^A-Za-z0-9._ -]"), "_").trim().take(120).ifBlank { "qrmenu-file" }
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        val dir = ShareProvider.folder(this, "exports")!!
        dir.mkdirs()
        dir.listFiles()?.sortedByDescending { it.lastModified() }?.drop(20)?.forEach { it.delete() }
        File(dir, safe).writeBytes(bytes)
        var where = safe
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, safe)
                    put(MediaStore.MediaColumns.MIME_TYPE, mime.ifBlank { ShareProvider.mimeOf(safe) })
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                    values.clear()
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)
                    where = "Downloads/$safe"
                }
            } catch (e: Exception) {
                Log.w(ServerService.TAG, "Downloads: $e")
            }
        }
        ui.post {
            toast(tr("saved_file", "where" to where))
            share(ShareProvider.uriFor(this, "exports", safe), safe)
        }
        return where
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQ_WEB_FILE -> {
                val result = if (resultCode != RESULT_OK || data == null) {
                    null
                } else {
                    val clip = data.clipData
                    if (clip != null && clip.itemCount > 0) {
                        Array(clip.itemCount) { clip.getItemAt(it).uri }
                    } else {
                        data.data?.let { arrayOf(it) }
                    }
                }
                fileCallback?.onReceiveValue(result)
                fileCallback = null
            }
            REQ_RESTORE -> {
                val uri = data?.data
                if (resultCode == RESULT_OK && uri != null) restoreFrom(uri)
            }
        }
    }

    companion object {
        const val TAB_SERVER = "server"
        const val TAB_ADMIN = "admin"
        const val TAB_KITCHEN = "kitchen"
        const val TAB_CASHIER = "cashier"
        private const val REQ_WEB_FILE = 10
        private const val REQ_RESTORE = 11
        private const val REQ_FIRST_RUN = 12
        private const val REQ_PERMISSION = 13

        private const val BRAND = 0xFFEA580C.toInt()
        private const val DARK = 0xFF1C1917.toInt()
        private const val INK = 0xFF1C1917.toInt()
        private const val MUTED = 0xFF78716C.toInt()
        private const val LINE = 0xFFE7E5E4.toInt()
        private const val BACKGROUND = 0xFFFAFAF9.toInt()
        private const val GREEN = 0xFF15803D.toInt()
        private const val AMBER = 0xFFB45309.toInt()
        private const val RED = 0xFFB91C1C.toInt()
    }
}
