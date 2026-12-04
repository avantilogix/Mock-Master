import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ConsoleLog, TwaGenerator, TwaManifest } from '@bubblewrap/core';

const target = resolve('android/generated');
const appVersion = 32;
const razorpayCheckoutVersion = '1.6.41';
const keystore = process.env.MISSION_SELECTION_KEYSTORE_PATH;
if (!keystore) throw new Error('Set MISSION_SELECTION_KEYSTORE_PATH.');

await mkdir(target, { recursive: true });
const manifest = await TwaManifest.fromWebManifest('https://mission-selection-ba819.web.app/manifest.webmanifest');
manifest.host = 'mission-selection-ba819.web.app';
manifest.startUrl = '/';
manifest.name = 'Mission Selection';
manifest.launcherName = 'Mission Selection';
manifest.packageId = 'com.avantilogix.missionselection';
manifest.appVersionCode = appVersion;
manifest.appVersionName = String(appVersion);
manifest.display = 'standalone';
manifest.orientation = 'default';
manifest.minSdkVersion = 24;
manifest.signingKey = { path: keystore, alias: process.env.MISSION_SELECTION_ALIAS || 'missionselection' };
manifest.generatorApp = 'bubblewrap-cli';

const manifestPath = resolve(target, 'twa-manifest.json');
await manifest.saveToFile(manifestPath);
await new TwaGenerator().createTwaProject(target, manifest, new ConsoleLog('Generating Android project'));
const launcher = resolve(target, 'app/src/main/java/com/avantilogix/missionselection/LauncherActivity.java');
const offlineHtml = await readFile(resolve('public/offline.html'), 'utf8');
await writeFile(launcher, `package com.avantilogix.missionselection;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.content.SharedPreferences;
import android.app.AlertDialog;
import android.view.View;
import android.view.WindowManager;
import android.window.OnBackInvokedDispatcher;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.util.Base64;

import com.razorpay.Checkout;
import com.razorpay.PaymentData;
import com.razorpay.PaymentResultWithDataListener;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.LinkedHashSet;
import java.util.Locale;

public class LauncherActivity extends Activity implements PaymentResultWithDataListener {
    private static final String HOST = "mission-selection-ba819.web.app";
    private static final String START_URL = "https://" + HOST + "/";
    private static final String OFFLINE_HTML = ${JSON.stringify(offlineHtml)};
    private static final int CHOOSE_FILES = 2401;
    private static final int SAVE_DOWNLOAD = 2402;
    private WebView webView;
    private FrameLayout content;
    private View fullscreenVideo;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private int previousOrientation;
    private int previousSystemUi;
    private boolean wasFullscreen;
    private ValueCallback<Uri[]> pendingFiles;
    private boolean paymentInProgress;
    private boolean backNavigationPending;
    private File pendingDownload;
    private String pendingDownloadName;
    private String pendingDownloadType;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
        }
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE);
        webView = new WebView(this);
        SharedPreferences preferences = getSharedPreferences("mission_selection", MODE_PRIVATE);
        int cachedVersion = preferences.getInt("web_cache_version", 0);
        if (cachedVersion < ${appVersion}) {
            webView.clearCache(true);
            webView.clearHistory();
            preferences.edit().putInt("web_cache_version", ${appVersion}).apply();
        }
        webView.setLongClickable(false);
        webView.setOnLongClickListener(view -> true);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams parameters) {
                finishFileSelection(null);
                pendingFiles = callback;
                LinkedHashSet<String> types = new LinkedHashSet<>();
                for (String accepted : parameters.getAcceptTypes()) {
                    for (String entry : accepted.split(",")) {
                        String type = entry.trim().toLowerCase(Locale.ROOT);
                        if (type.startsWith(".")) {
                            type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
                        }
                        if (type != null && type.contains("/")) types.add(type);
                    }
                }
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.setType(types.size() == 1 ? types.iterator().next() : "*/*");
                if (types.size() > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                        parameters.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(intent, CHOOSE_FILES);
                } catch (ActivityNotFoundException error) {
                    finishFileSelection(null);
                    Toast.makeText(LauncherActivity.this,
                            "No file picker is available. Enable the Files app and try again.",
                            Toast.LENGTH_LONG).show();
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenVideo != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                previousOrientation = getRequestedOrientation();
                previousSystemUi = getWindow().getDecorView().getSystemUiVisibility();
                wasFullscreen = (getWindow().getAttributes().flags
                        & WindowManager.LayoutParams.FLAG_FULLSCREEN) != 0;
                fullscreenVideo = view;
                fullscreenCallback = callback;
                content.setBackgroundColor(Color.BLACK);
                content.addView(view, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                webView.setVisibility(View.GONE);
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            }

            @Override
            public void onHideCustomView() {
                hideFullscreenVideo();
            }
        });
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " MissionSelectionSecureApp/${appVersion}");
        Checkout.preload(getApplicationContext());
        webView.addJavascriptInterface(new PaymentBridge(), "MissionSelectionPayments");
        webView.addJavascriptInterface(new DownloadBridge(), "MissionSelectionDownloads");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && HOST.equals(request.getUrl().getHost())) {
                    view.stopLoading();
                    view.loadDataWithBaseURL(START_URL, OFFLINE_HTML, "text/html", "UTF-8", START_URL);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (HOST.equals(uri.getHost()) && "https".equals(uri.getScheme())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException error) {
                    Toast.makeText(LauncherActivity.this, "No app was found to open this link.",
                            Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        content = new FrameLayout(this);
        content.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(content);
        webView.loadUrl(START_URL);
    }

    // Lets the website open Razorpay's native Checkout. Orders are created and payments are
    // verified by the server; the app only collects the payment.
    private class PaymentBridge {
        @JavascriptInterface
        public void open(String request) {
            runOnUiThread(() -> startPayment(request));
        }
    }

    private class DownloadBridge {
            @JavascriptInterface
            public boolean begin(String request) {
                try {
                    JSONObject input = new JSONObject(request);
                    abortDownload();
                    pendingDownloadName = input.getString("name");
                    pendingDownloadType = input.optString("type", "application/octet-stream");
                    pendingDownload = File.createTempFile("mission-selection-", ".download", getCacheDir());
                    return true;
                } catch (Exception error) {
                    abortDownload();
                    return false;
                }
            }

            @JavascriptInterface
            public boolean append(String data) {
                if (pendingDownload == null) return false;
                try (FileOutputStream output = new FileOutputStream(pendingDownload, true)) {
                    output.write(Base64.decode(data, Base64.DEFAULT));
                    return true;
                } catch (Exception error) {
                    return false;
                }
            }

            @JavascriptInterface
            public void finish() {
                if (pendingDownload == null || pendingDownloadName == null) return;
                runOnUiThread(LauncherActivity.this::finishDownload);
            }

            @JavascriptInterface
            public void abort() {
                abortDownload();
            }
    }

    private void finishDownload() {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(pendingDownloadType);
        intent.putExtra(Intent.EXTRA_TITLE, pendingDownloadName);
        startActivityForResult(intent, SAVE_DOWNLOAD);
    }

    private void abortDownload() {
        if (pendingDownload != null) pendingDownload.delete();
        pendingDownload = null;
        pendingDownloadName = null;
        pendingDownloadType = null;
    }

    private void startPayment(String request) {
        String page = webView.getUrl();
        if (page == null || !HOST.equals(Uri.parse(page).getHost())) {
            reportPayment(1, "Payments can only start from the Mission Selection website.");
            return;
        }
        try {
            JSONObject input = new JSONObject(request);
            String key = input.getString("key");
            String orderId = input.getString("order_id");
            long amount = input.getLong("amount");
            if (!key.startsWith("rzp_") || !orderId.startsWith("order_") || amount < 100) {
                throw new JSONException("Invalid payment request.");
            }
            String description = input.optString("description", "");
            if (description == null) description = "";
            description = description.trim();
            if (description.isEmpty()) description = "Course purchase";
            JSONObject options = new JSONObject();
            options.put("name", "Mission Selection");
            options.put("description", description.length() > 100 ? description.substring(0, 100) : description);
            options.put("currency", "INR");
            options.put("amount", amount);
            options.put("order_id", orderId);
            options.put("theme.color", "#0D57B8");
            Checkout checkout = new Checkout();
            checkout.setKeyID(key);
            paymentInProgress = true;
            checkout.open(this, options);
        } catch (JSONException | RuntimeException error) {
            reportPayment(1, "Could not start the payment. Please try again.");
        }
    }

    @Override
    public void onPaymentSuccess(String paymentId, PaymentData data) {
        paymentInProgress = false;
        if (paymentId == null || data == null || data.getOrderId() == null ||
                data.getSignature() == null) {
            reportPayment(4, "Payment response was incomplete. Please try again.");
            return;
        }
        try {
            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("razorpay_payment_id", paymentId);
            result.put("razorpay_order_id", data.getOrderId());
            result.put("razorpay_signature", data.getSignature());
            sendPaymentResult(result);
        } catch (JSONException error) {
            reportPayment(4, "Payment completed but its result could not be read. Contact support with payment ID " + paymentId + ".");
        }
    }

    @Override
    public void onPaymentError(int code, String response, PaymentData data) {
        paymentInProgress = false;
        String message = response;
        try {
            if (response != null) message = new JSONObject(response).getJSONObject("error").getString("description");
        } catch (JSONException | RuntimeException ignored) {
            // The SDK sometimes returns plain text instead of Razorpay's JSON error.
        }
        if (code == 2 || message == null || message.trim().isEmpty()) {
            reportPayment(2, "Payment cancelled. You have not been charged.");
        } else {
            reportPayment(code, message);
        }
    }

    private void reportPayment(int code, String message) {
        paymentInProgress = false;
        try {
            JSONObject result = new JSONObject();
            result.put("ok", false);
            result.put("code", code);
            result.put("description", message == null ? "Payment failed." : message);
            sendPaymentResult(result);
        } catch (JSONException ignored) {
            // Building a two-field JSON object cannot realistically fail.
        }
    }

    private void sendPaymentResult(JSONObject result) {
        webView.evaluateJavascript("window.onNativeRazorpayResult && window.onNativeRazorpayResult(" + result + ")", null);
    }

    private void finishFileSelection(Uri[] files) {
        ValueCallback<Uri[]> callback = pendingFiles;
        pendingFiles = null;
        if (callback != null) callback.onReceiveValue(files);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == SAVE_DOWNLOAD) {
            File file = pendingDownload;
            String name = pendingDownloadName;
            pendingDownload = null;
            pendingDownloadName = null;
            pendingDownloadType = null;
            if (resultCode != RESULT_OK || data == null || data.getData() == null || file == null) {
                if (file != null) file.delete();
                Toast.makeText(this, "Download cancelled.", Toast.LENGTH_SHORT).show();
                return;
            }
            try (InputStream input = new FileInputStream(file);
                 OutputStream output = getContentResolver().openOutputStream(data.getData())) {
                if (output == null) throw new IllegalStateException("No output stream");
                byte[] buffer = new byte[64 * 1024];
                for (int count; (count = input.read(buffer)) != -1;) output.write(buffer, 0, count);
                Toast.makeText(this, name + " saved to your device.", Toast.LENGTH_LONG).show();
            } catch (Exception error) {
                Toast.makeText(this, "Could not save this file to your device.",
                        Toast.LENGTH_LONG).show();
            } finally {
                file.delete();
            }
            return;
        }
        if (requestCode != CHOOSE_FILES || pendingFiles == null) return;
        if (resultCode != RESULT_OK || data == null) {
            finishFileSelection(null);
            return;
        }
        Uri[] files;
        if (data.getClipData() != null) {
            int count = data.getClipData().getItemCount();
            files = new Uri[count];
            for (int index = 0; index < count; index++) {
                files[index] = data.getClipData().getItemAt(index).getUri();
            }
        } else {
            files = data.getData() == null ? null : new Uri[] { data.getData() };
        }
        if (files != null) {
            for (Uri file : files) {
                if (file == null || !"content".equals(file.getScheme())) {
                    finishFileSelection(null);
                    Toast.makeText(this, "Choose a file using the system Files picker.",
                            Toast.LENGTH_LONG).show();
                    return;
                }
            }
        }
        finishFileSelection(files);
    }

    private void hideFullscreenVideo() {
        if (fullscreenVideo == null) return;
        content.removeView(fullscreenVideo);
        fullscreenVideo = null;
        webView.setVisibility(View.VISIBLE);
        if (!wasFullscreen) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        getWindow().getDecorView().setSystemUiVisibility(previousSystemUi);
        setRequestedOrientation(previousOrientation);
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        callback.onCustomViewHidden();
    }

    @Override
    protected void onResume() {
        super.onResume();
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE);
        webView.onResume();
    }

    @Override
    protected void onPause() {
        webView.onPause();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (paymentInProgress) {
            new AlertDialog.Builder(this)
                .setTitle("Cancel payment?")
                .setMessage("The Razorpay transaction will be cancelled and you will not be charged.")
                .setNegativeButton("Keep Paying", null)
                .setPositiveButton("Cancel", (dialog, which) -> {
                    reportPayment(2, "Payment cancelled. You have not been charged.");
                })
                .show();
            return;
        }
        if (fullscreenVideo != null) {
            hideFullscreenVideo();
            return;
        }
        if (backNavigationPending) return;
        backNavigationPending = true;
        webView.evaluateJavascript(
            "typeof window.__missionSelectionBack === 'function' ? window.__missionSelectionBack() : null",
            handled -> {
                backNavigationPending = false;
                if (isFinishing() || "true".equals(handled)) return;
                if (!"false".equals(handled) && webView.canGoBack()) webView.goBack();
                else new AlertDialog.Builder(this)
                    .setTitle("Exit Mission Selection?")
                    .setMessage("Do you want to close the app?")
                    .setNegativeButton("Stay", null)
                    .setPositiveButton("Exit", (dialog, which) -> finish())
                    .show();
            });
    }

    @Override
    protected void onDestroy() {
        finishFileSelection(null);
        abortDownload();
        hideFullscreenVideo();
        webView.loadUrl("about:blank");
        webView.destroy();
        super.onDestroy();
    }

}
`);
const androidManifest = resolve(target, 'app/src/main/AndroidManifest.xml');
const manifestSource = await readFile(androidManifest, 'utf8');
await writeFile(androidManifest, manifestSource
  .replace('<manifest xmlns:android=', '<manifest xmlns:android=')
  .replace('    <application', '    <uses-permission android:name="android.permission.INTERNET" />\n\n    <application')
  .replace('android:name="LauncherActivity"', 'android:name="LauncherActivity"\n            android:theme="@android:style/Theme.Material.Light.NoActionBar"\n            android:enableOnBackInvokedCallback="true"')
  .replace(/<activity\b[^>]*android:name="LauncherActivity"[^>]*>/, activity => {
    const configChanges = /android:configChanges="([^"]*)"/;
    const existing = configChanges.exec(activity);
    const changes = [...new Set([...(existing?.[1].split('|') || []),
      'orientation', 'screenSize', 'smallestScreenSize', 'keyboardHidden'])].join('|');
    return existing ? activity.replace(configChanges, `android:configChanges="${changes}"`) :
      activity.replace('>', ` android:configChanges="${changes}">`);
  }));
const checksum = createHash('sha1').update(await readFile(manifestPath)).digest('hex');
await writeFile(resolve(target, 'manifest-checksum.txt'), checksum);

// Razorpay's native Android SDK (Standard Checkout) comes from Maven Central; keep its callbacks and the
// website bridge from being stripped or renamed in release builds.
const moduleGradle = resolve(target, 'app/build.gradle');
await writeFile(moduleGradle, (await readFile(moduleGradle, 'utf8'))
  .replace(/(implementation 'com\.google\.androidbrowserhelper:androidbrowserhelper:[^']+')/,
    (_match, existing) => `${existing}\n        implementation 'com.razorpay:checkout:${razorpayCheckoutVersion}'`)
  .replace('    buildTypes {',
    `    signingConfigs {
        release {
            storeFile file(System.getenv('MISSION_SELECTION_KEYSTORE_PATH') ?: '../../mission-selection-release.jks')
            storePassword System.getenv('MISSION_SELECTION_STORE_PASSWORD')
            keyAlias System.getenv('MISSION_SELECTION_ALIAS') ?: 'missionselection'
            keyPassword System.getenv('MISSION_SELECTION_KEY_PASSWORD') ?: System.getenv('MISSION_SELECTION_STORE_PASSWORD')
        }
    }
    buildTypes {`)
  .replace('    buildTypes {\n        release {\n', '    buildTypes {\n        release {\n            signingConfig signingConfigs.release\n')
  .replace('minifyEnabled true', "minifyEnabled true\n            proguardFiles 'proguard-rules.pro'"));
const rootGradle = resolve(target, 'build.gradle');
await writeFile(rootGradle, (await readFile(rootGradle, 'utf8'))
  .replace(/(allprojects\s*\{\s*repositories\s*\{\s*google\(\))/, '$1\n        mavenCentral()'));
await writeFile(resolve(target, 'app/proguard-rules.pro'), `-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
-keepattributes *Annotation*
-dontwarn com.razorpay.**
-dontwarn proguard.annotation.**
-keep class com.razorpay.** {*;}
-keepclasseswithmembers class * {
    public void onPayment*(...);
}
`);
console.log(`Generated Mission Selection Android project for ${manifest.packageId}.`);
