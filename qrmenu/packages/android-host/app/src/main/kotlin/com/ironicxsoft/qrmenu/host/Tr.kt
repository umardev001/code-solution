package com.ironicxsoft.qrmenu.host

/** Texts of the native screens in English and Urdu (the web screens have their own). */
class Tr(val lang: String) {
    operator fun invoke(key: String, vararg args: Pair<String, Any?>): String {
        val pair = TEXTS[key] ?: return key
        var s = if (lang == "ur") pair.second else pair.first
        for ((k, v) in args) s = s.replace("{$k}", v?.toString() ?: "")
        return s
    }

    companion object {
        private val TEXTS: Map<String, Pair<String, String>> = mapOf(
            "tab_server" to ("Server" to "سرور"),
            "tab_admin" to ("Admin" to "ایڈمن"),
            "tab_kitchen" to ("Kitchen" to "کچن"),
            "tab_cashier" to ("Cashier" to "کیشیئر"),
            "lang_other" to ("اردو" to "EN"),

            "running" to ("Server is running" to "سرور چل رہا ہے"),
            "starting" to ("Server is starting…" to "سرور شروع ہو رہا ہے…"),
            "stopped" to ("Server is stopped" to "سرور بند ہے"),
            "failed" to ("Server could not start" to "سرور شروع نہیں ہو سکا"),
            "running_detail" to ("Port {port} · keeps running with the screen off" to "پورٹ {port} · اسکرین بند ہونے پر بھی چلتا رہے گا"),
            "start" to ("Start server" to "سرور چلائیں"),
            "stop" to ("Stop server" to "سرور بند کریں"),
            "stop_confirm" to ("Stop the server? Phones cannot order until you start it again." to "سرور بند کریں؟ دوبارہ چلانے تک کوئی فون آرڈر نہیں کر سکے گا۔"),
            "server_not_running" to ("Start the server first" to "پہلے سرور چلائیں"),

            "address_title" to ("Open on staff phones" to "اسٹاف کے فون پر یہ کھولیں"),
            "address_hint" to ("Phones must be on the same Wi-Fi as this phone. Scan the code or type the address." to "فون اسی وائی فائی پر ہوں جس پر یہ فون ہے۔ کوڈ اسکین کریں یا ایڈریس لکھیں۔"),
            "other_addresses" to ("Other addresses: {list}" to "دوسرے ایڈریس: {list}"),
            "no_network" to ("No Wi-Fi: connect this phone to the restaurant Wi-Fi (or turn on its hotspot)." to "وائی فائی نہیں: اس فون کو ریسٹورنٹ کے وائی فائی سے جوڑیں (یا اس کا ہاٹ اسپاٹ آن کریں)۔"),

            "warn_battery" to ("Battery {pct}%: put the server phone on the charger." to "بیٹری {pct}%: سرور فون کو چارجر پر لگائیں۔"),
            "warn_ip" to ("The IP address changed from {old} to {ip}. The QR cards still point to {old}: fix the IP in the router (DHCP reservation) or print new QR cards." to "آئی پی ایڈریس {old} سے {ip} ہو گیا ہے۔ کیو آر کارڈ ابھی {old} پر ہیں: راؤٹر میں آئی پی فکس کریں (DHCP reservation) یا نئے کیو آر کارڈ پرنٹ کریں۔"),
            "ip_ok" to ("New IP is OK (new cards printed)" to "نیا آئی پی ٹھیک ہے (نئے کارڈ پرنٹ ہو گئے)"),
            "warn_battery_opt" to ("Battery optimization is ON for this app: Android may stop the server. Turn it off below." to "اس ایپ کے لیے بیٹری آپٹیمائزیشن آن ہے: اینڈرائیڈ سرور بند کر سکتا ہے۔ نیچے سے بند کریں۔"),
            "warn_notifications" to ("Notifications are off: you will not see server alerts." to "نوٹیفکیشن بند ہیں: سرور کے الرٹ نظر نہیں آئیں گے۔"),
            "test_api_on" to ("TEST MODE: the test API is on (debug build). Do not use this phone in the restaurant like this." to "ٹیسٹ موڈ: ٹیسٹ API آن ہے۔ اس حالت میں یہ فون ریسٹورنٹ میں استعمال نہ کریں۔"),

            "devices_title" to ("Connected now" to "ابھی جڑے ہوئے"),
            "devices_line" to ("{staff} staff screens · {customers} customer phones" to "{staff} اسٹاف اسکرینیں · {customers} کسٹمر فون"),

            "setup_title" to ("Phone setup (do this once)" to "فون سیٹ اپ (ایک بار کریں)"),
            "setup_hint" to ("So that Android never stops the server. This phone: {brand}" to "تاکہ اینڈرائیڈ سرور کو کبھی بند نہ کرے۔ یہ فون: {brand}"),
            "check_battery_opt" to ("Battery optimization: off for QR Menu Server" to "بیٹری آپٹیمائزیشن: QR Menu Server کے لیے بند"),
            "check_notifications" to ("Notifications allowed" to "نوٹیفکیشن کی اجازت"),
            "check_bluetooth" to ("Nearby devices allowed (Bluetooth printers)" to "قریبی ڈیوائسز کی اجازت (بلوٹوتھ پرنٹر)"),
            "check_autostart" to ("Autostart: ON for QR Menu Server" to "آٹو اسٹارٹ: QR Menu Server کے لیے آن"),
            "check_no_restrictions" to ("Battery saver: \"No restrictions\" / \"Unrestricted\" (App info > Battery)" to "بیٹری سیور: \"No restrictions\" / \"Unrestricted\" (App info > Battery)"),
            "check_lock_recents" to ("Lock the app in recent apps (open recents, press and hold the app, tap the lock)" to "ریسنٹ ایپس میں ایپ لاک کریں (ریسنٹ کھولیں، ایپ کو دبا کر رکھیں، لاک دبائیں)"),
            "check_unlock" to ("After a restart, unlock the phone once: Android starts apps only after the first unlock" to "ری اسٹارٹ کے بعد فون ایک بار ان لاک کریں: اینڈرائیڈ پہلے ان لاک کے بعد ہی ایپ چلاتا ہے"),
            "check_charger" to ("Keep the phone on the charger, near the router" to "فون کو چارجر پر اور راؤٹر کے قریب رکھیں"),
            "open" to ("Open" to "کھولیں"),
            "allow" to ("Allow" to "اجازت دیں"),

            "backups_title" to ("Backups" to "بیک اپ"),
            "backups_line" to ("{count} backups on this phone · newest {when}" to "اس فون پر {count} بیک اپ · تازہ ترین {when}"),
            "backups_none" to ("No backup yet" to "ابھی کوئی بیک اپ نہیں"),
            "backups_hint" to ("Made at every day close and every 2 hours; the last 30 stay on this phone. Send one to WhatsApp or Google Drive every day: if the phone is lost, so is the data on it." to "ہر دن بند کرنے پر اور ہر 2 گھنٹے بعد بنتا ہے؛ آخری 30 اس فون پر رہتے ہیں۔ روز ایک بیک اپ واٹس ایپ یا گوگل ڈرائیو پر بھیجیں: فون گم ہوا تو اس کا ڈیٹا بھی گیا۔"),
            "backup_now" to ("Backup now" to "ابھی بیک اپ"),
            "backup_share" to ("Share backup" to "بیک اپ بھیجیں"),
            "backup_restore" to ("Restore from file" to "فائل سے واپس لائیں"),
            "backup_made" to ("Backup saved: {name}" to "بیک اپ محفوظ: {name}"),
            "restore_confirm" to ("Replace ALL data on this phone with \"{name}\"? The current data is backed up first." to "اس فون کا سارا ڈیٹا \"{name}\" سے بدل دیں؟ موجودہ ڈیٹا کا پہلے بیک اپ بنے گا۔"),
            "restore_done" to ("Restored: {items} menu items, {orders} orders. Staff must log in again." to "واپس آ گیا: {items} مینو آئٹم، {orders} آرڈر۔ اسٹاف دوبارہ لاگ ان کرے۔"),
            "restore" to ("Restore" to "واپس لائیں"),
            "owner_pin" to ("Owner PIN" to "مالک کا پن"),
            "wrong_pin" to ("Wrong PIN" to "غلط پن"),

            "printers_title" to ("Bluetooth printers" to "بلوٹوتھ پرنٹر"),
            "printers_hint" to ("Pair the printer in Android Bluetooth settings (PIN is often 0000 or 1234), then add it in Admin > Printers with this address." to "پرنٹر کو اینڈرائیڈ بلوٹوتھ سیٹنگز میں پیئر کریں (پن اکثر 0000 یا 1234)، پھر ایڈمن > پرنٹرز میں یہ ایڈریس لکھ کر شامل کریں۔"),
            "printers_none" to ("No paired Bluetooth device yet" to "ابھی کوئی پیئرڈ بلوٹوتھ ڈیوائس نہیں"),
            "printers_permission" to ("Allow \"Nearby devices\" to see the printers" to "پرنٹر دیکھنے کے لیے \"قریبی ڈیوائسز\" کی اجازت دیں"),
            "bt_settings" to ("Bluetooth settings" to "بلوٹوتھ سیٹنگز"),
            "copy" to ("Copy" to "کاپی"),
            "copied" to ("Copied {text}" to "کاپی ہو گیا {text}"),

            "version" to ("Version {v} · data: {dir}" to "ورژن {v} · ڈیٹا: {dir}"),
            "cancel" to ("Cancel" to "منسوخ"),
            "ok" to ("OK" to "ٹھیک ہے"),
            "error" to ("Error: {msg}" to "خرابی: {msg}"),
            "saved_file" to ("Saved: {where}" to "محفوظ: {where}"),
            "waiting" to ("Waiting for the server…" to "سرور کا انتظار…"),
            "first_run" to ("Welcome! This phone is now the restaurant server.\n\n1. Allow notifications.\n2. Allow \"Don't optimize\" for the battery, so Android never stops the server.\n3. Then finish the setup in the Admin tab." to "خوش آمدید! یہ فون اب ریسٹورنٹ کا سرور ہے۔\n\n1. نوٹیفکیشن کی اجازت دیں۔\n2. بیٹری کے لیے \"Don't optimize\" کی اجازت دیں تاکہ اینڈرائیڈ سرور بند نہ کرے۔\n3. پھر ایڈمن ٹیب میں سیٹ اپ مکمل کریں۔"),
            "continue" to ("Continue" to "آگے"),

            "alert_battery_title" to ("Server phone battery {pct}%" to "سرور فون کی بیٹری {pct}%"),
            "alert_ip_title" to ("Server IP address changed" to "سرور کا آئی پی بدل گیا"),
            "alert_start_failed" to ("QR Menu server did not start" to "QR Menu سرور شروع نہیں ہوا"),
            "port_busy" to ("Port {port} is used by another app. Close that app or restart the phone." to "پورٹ {port} کوئی دوسری ایپ استعمال کر رہی ہے۔ وہ ایپ بند کریں یا فون ری اسٹارٹ کریں۔"),
        )
    }
}
