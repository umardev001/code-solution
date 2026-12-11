package com.ironicxsoft.qrmenu.staff;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.net.Inet4Address;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * QR Menu Staff app (spec Section 9): the web UI of the QR Menu server in a WebView, plus
 *  - the screen stays on while the app is open (kitchen / waiter screens on a stand)
 *  - beeps without a first tap, vibration and notifications for new orders and calls
 *  - finds the server on the WiFi (www/index.html scans the phone's own network)
 * The page reaches Android through window.QRMenuNative (see packages/web/src/lib/sound.ts).
 */
public class MainActivity extends BridgeActivity {

    static final String CHANNEL_ID = "orders";
    static final String PREFS = "qrmenu";
    private int nextNotificationId = 1;
    private boolean inForeground = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // keep the web page clear of the status bar, notch and navigation bar
        View decor = getWindow().getDecorView();
        decor.setBackgroundColor(0xFF1C1917);
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), decor);
        bars.setAppearanceLightStatusBars(false);
        bars.setAppearanceLightNavigationBars(false);

        WebView web = getBridge().getWebView();
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new NativeBridge(), "QRMenuNative");

        createNotificationChannel();
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        inForeground = true;
    }

    @Override
    public void onPause() {
        super.onPause();
        inForeground = false;
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void createNotificationChannel() {
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Orders and calls", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("New orders, waiter calls and ready food");
        channel.enableVibration(true);
        channel.setVibrationPattern(new long[] { 0, 300, 150, 300 });
        channel.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build()
        );
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.createNotificationChannel(channel);
    }

    /** Methods the web page can call: window.QRMenuNative.vibrate('[200,100,200]') etc. */
    public class NativeBridge {

        @JavascriptInterface
        public String appVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        /** pattern like the web's navigator.vibrate: [on, off, on, ...] in milliseconds */
        @JavascriptInterface
        public void vibrate(String patternJson) {
            try {
                JSONArray a = new JSONArray(patternJson);
                long[] pattern = new long[a.length() + 1];
                pattern[0] = 0;
                for (int i = 0; i < a.length(); i++) pattern[i + 1] = Math.max(0, Math.min(5000, a.getLong(i)));
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null && v.hasVibrator()) v.vibrate(VibrationEffect.createWaveform(pattern, -1));
            } catch (Exception ignored) {
                // a bad pattern must never break the page
            }
        }

        /** a notification when the app is not on the screen (on screen the page beeps itself) */
        @JavascriptInterface
        @SuppressLint("MissingPermission")
        public void notify(String title, String body) {
            if (inForeground) return;
            if (Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            Intent open = new Intent(MainActivity.this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(
                MainActivity.this,
                0,
                open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );
            NotificationCompat.Builder n = new NotificationCompat.Builder(MainActivity.this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_qrmenu)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pi);
            NotificationManagerCompat.from(MainActivity.this).notify(nextNotificationId++, n.build());
        }

        @JavascriptInterface
        public String getServer() {
            return prefs().getString("server", "");
        }

        @JavascriptInterface
        public void setServer(String url) {
            prefs().edit().putString("server", url == null ? "" : url).apply();
        }

        /** back to the connect page to pick another server */
        @JavascriptInterface
        public void changeServer() {
            runOnUiThread(() -> getBridge().getWebView().loadUrl(getBridge().getAppUrl() + "?change=1"));
        }

        /** this phone's WiFi address, for the server search: {"ip":"192.168.1.23","prefix":24} */
        @JavascriptInterface
        public String wifiInfo() {
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                Network network = cm == null ? null : cm.getActiveNetwork();
                LinkProperties lp = network == null ? null : cm.getLinkProperties(network);
                if (lp == null) return "null";
                for (LinkAddress la : lp.getLinkAddresses()) {
                    if (la.getAddress() instanceof Inet4Address && !la.getAddress().isLoopbackAddress()) {
                        JSONObject o = new JSONObject();
                        o.put("ip", la.getAddress().getHostAddress());
                        o.put("prefix", la.getPrefixLength());
                        return o.toString();
                    }
                }
            } catch (Exception ignored) {
                // no network info: the page tries the usual router networks
            }
            return "null";
        }
    }
}
