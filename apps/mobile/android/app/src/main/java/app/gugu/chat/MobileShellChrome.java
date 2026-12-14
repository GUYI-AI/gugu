package app.gugu.chat;

import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.View;
import android.view.animation.Interpolator;
import android.view.ViewTreeObserver;
import android.view.Window;

import androidx.core.content.ContextCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;
import java.util.Locale;

/**
 * @@@mobile-shell-chrome - The system bars (status, navigation) are the shell's; they follow the tone the page is in.
 * Edge-to-edge leaves them transparent over the window's background, so the tone is that background plus the icons'
 * light/dark. The page's theme is the one truth (`<html data-theme>`, host-theme.ts) and the shell cannot ask it: the
 * page tells it on every change (`syncTone`), as it tells the desktop's main process its window tone (@@@window-tone).
 * The native startup mirror remembers the last preference until the page tells it again.
 * With no OS mirror (first install/upgrade), the launch freezes the actual system tone until real content.
 */
@CapacitorPlugin(name = "GuguShellChrome")
public class MobileShellChrome extends Plugin {
    @PluginMethod
    public void startupClock(PluginCall call) {
        call.resolve(new JSObject().put("elapsedMs", StartupTrace.now()));
    }

    @PluginMethod
    public void startupContext(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(((MainActivity) getActivity()).startup().context()));
    }

    @PluginMethod
    public void startupFrame(PluginCall call) {
        String kind = call.getString("kind");
        if (!"motion".equals(kind) && !"content".equals(kind)) { call.reject("invalid startup frame kind"); return; }
        getActivity().runOnUiThread(() -> {
            StartupSurface startup = ((MainActivity) getActivity()).startup();
            if ("content".equals(kind)) startup.contentReady(call.getString("attemptId"), getBridge().getWebView(), call);
            else startup.frame(call.getString("attemptId"), getBridge().getWebView(), call);
        });
    }

    @PluginMethod
    public void startupReactCommit(PluginCall call) {
        getActivity().runOnUiThread(() -> ((MainActivity) getActivity()).startup()
                .reactCommit(call.getString("attemptId"), call));
    }

    @PluginMethod
    public void startupContentReady(PluginCall call) {
        getActivity().runOnUiThread(() -> ((MainActivity) getActivity()).startup()
                .contentReady(call.getString("attemptId"), getBridge().getWebView(), call));
    }

    @PluginMethod
    public void startupTiming(PluginCall call) {
        if (BuildConfig.DEBUG) android.util.Log.d("GuguStartup", "web_timing elapsedMs=" + StartupTrace.now()
                + " web=" + call.getObject("timing", new JSObject()));
        call.resolve();
    }

    @PluginMethod
    public void startupFailed(PluginCall call) {
        getActivity().runOnUiThread(() -> ((MainActivity) getActivity()).startup()
                .fail(call.getString("attemptId"), "web_module_or_brand_failed", call));
    }

    private View keyboardRoot;
    private ViewTreeObserver keyboardObserver;
    private Boolean keyboardVisible;
    private Float keyboardInset;
    private boolean keyboardMoving;
    private boolean destroyed;
    private final ViewTreeObserver.OnGlobalLayoutListener keyboardLayout = () -> publishKeyboard(false);
    // A floating IME can change visibility without resizing the layout.
    private final ViewTreeObserver.OnPreDrawListener keyboardDraw = () -> { publishKeyboard(false); return true; };

    @Override
    public void load() {
        getActivity().runOnUiThread(this::observeKeyboard);
    }

    @Override
    protected void handleOnResume() {
        getActivity().runOnUiThread(this::observeKeyboard);
    }

    // @@@keyboard-told-to-page - The keyboard never changes the WebView's size (AndroidManifest adjustNothing; Capacitor's
    // SystemBars then keeps the IME insets from the WebView, so its visual viewport does not shrink either). A resized
    // WebView shows its last frame, cut at the new edge, until it draws at the new size: a sheet at the old bottom
    // vanished for 2–5 frames (#5487 mark1, the corner stamp still read the old height). The page is told how much of the
    // WebView the keyboard will cover, how long it takes and on what curve, and leaves that space itself
    // (mobile/usePhoneViewport.ts), so every frame is the page's own. iOS does the same (GuguViewController.swift).
    private void observeKeyboard() {
        if (destroyed) return;
        keyboardRoot = getActivity().getWindow().getDecorView();
        ViewTreeObserver observer = keyboardRoot.getViewTreeObserver();
        if (observer != keyboardObserver) {
            removeKeyboardObservers();
            keyboardObserver = observer;
            observer.addOnGlobalLayoutListener(keyboardLayout);
            observer.addOnPreDrawListener(keyboardDraw);
            ViewCompat.setWindowInsetsAnimationCallback(getBridge().getWebView(), keyboardMotion);
        }
        // Resume republishes even an unchanged value; the page discards signals while hidden.
        keyboardRoot.post(() -> publishKeyboard(true));
    }

    // The insets an animation starts with are already its end: the page is told the end, the duration and the curve once,
    // and moves with the keyboard on its own. Without an animation (older systems, a floating IME) the change is told
    // when the layout sees it, with no motion.
    private final WindowInsetsAnimationCompat.Callback keyboardMotion =
            new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        @Override
        public void onPrepare(WindowInsetsAnimationCompat animation) {
            if (ime(animation)) keyboardMoving = true;
        }

        @Override
        public WindowInsetsAnimationCompat.BoundsCompat onStart(WindowInsetsAnimationCompat animation,
                                                                WindowInsetsAnimationCompat.BoundsCompat bounds) {
            if (ime(animation)) publishKeyboard(false, animation.getDurationMillis(), easing(animation.getInterpolator()));
            return bounds;
        }

        @Override
        public WindowInsetsCompat onProgress(WindowInsetsCompat insets, List<WindowInsetsAnimationCompat> running) {
            return insets;
        }

        @Override
        public void onEnd(WindowInsetsAnimationCompat animation) {
            if (!ime(animation)) return;
            keyboardMoving = false;
            publishKeyboard(false);
        }
    };

    private static boolean ime(WindowInsetsAnimationCompat animation) {
        return (animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0;
    }

    /** The interpolator as a CSS `linear()` easing, sampled; null (no interpolation) is linear. */
    static String easing(Interpolator interpolator) {
        if (interpolator == null) return "linear";
        StringBuilder points = new StringBuilder("linear(");
        for (int step = 0; step <= 24; step++) {
            if (step > 0) points.append(", ");
            points.append(String.format(Locale.ROOT, "%.4f", interpolator.getInterpolation(step / 24f)));
        }
        return points.append(")").toString();
    }

    private void publishKeyboard(boolean force) {
        // A change the running animation will tell is not told twice, as a jump, from the layout it causes.
        if (!keyboardMoving) publishKeyboard(force, 0, "linear");
    }

    private void publishKeyboard(boolean force, long duration, String easing) {
        if (destroyed || keyboardRoot == null || getBridge() == null) return;
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(keyboardRoot);
        View web = getBridge().getWebView();
        if (insets == null || web == null) return;
        boolean visible = insets.isVisible(WindowInsetsCompat.Type.ime());
        float inset = cover(web, keyboardRoot.getHeight() - insets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
        if (!force && keyboardVisible != null && keyboardVisible == visible && keyboardInset != null && keyboardInset == inset) return;
        keyboardVisible = visible;
        keyboardInset = inset;
        getBridge().triggerWindowJSEvent("gugu:phone-keyboard", new JSObject().put("visible", visible).put("inset", inset)
                .put("duration", duration).put("easing", easing).toString());
    }

    /** CSS pixels of the WebView below the keyboard's top edge (window pixels). */
    private static float cover(View web, int keyboardTop) {
        int[] origin = new int[2];
        web.getLocationInWindow(origin);
        int below = origin[1] + web.getHeight() - keyboardTop;
        return Math.max(0, below) / web.getResources().getDisplayMetrics().density;
    }

    private void removeKeyboardObservers() {
        if (keyboardObserver != null && keyboardObserver.isAlive()) {
            keyboardObserver.removeOnGlobalLayoutListener(keyboardLayout);
            keyboardObserver.removeOnPreDrawListener(keyboardDraw);
        }
        keyboardObserver = null;
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        removeKeyboardObservers();
        if (getBridge() != null && getBridge().getWebView() != null) ViewCompat.setWindowInsetsAnimationCallback(getBridge().getWebView(), null);
        keyboardRoot = null;
        keyboardVisible = null;
    }

    static void applyTo(Window window, boolean dark) {
        int color = ContextCompat.getColor(window.getContext(),
                dark ? R.color.gugu_mobile_shell_bar_dark : R.color.gugu_mobile_shell_bar_light);
        // On edge-to-edge Android the exposed system-bar margins show this background, and Android takes the color of
        // the three navigation buttons from it. Setting it clears the decor's padding, where SystemBars keeps those
        // margins, so ask for the insets again: the WebView asks only when its size changes.
        window.setBackgroundDrawable(new ColorDrawable(color));
        window.getDecorView().requestApplyInsets();
        // Android 14 and earlier still draw opaque bars; their default scrim does not follow the page.
        if (Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(color);
            window.setNavigationBarColor(color);
        }
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
    }

    @PluginMethod
    public void syncTone(PluginCall call) {
        String tone = call.getString("tone");
        if (!"light".equals(tone) && !"dark".equals(tone)) { call.reject("tone must be light or dark"); return; }
        String preference = call.getString("preference");
        // Old Web bundles sent tone only. Keep the entry compatible without inventing a preference.
        if (preference != null && !StartupTheme.validPreference(preference)) { call.reject("preference must be light, dark or system"); return; }
        boolean saved = preference == null || StartupTheme.persist(getContext(), preference, tone);
        getActivity().runOnUiThread(() -> {
            if (destroyed) { call.reject("startup activity was destroyed"); return; }
            ((MainActivity) getActivity()).startup().syncTone(preference, tone);
            if (saved) call.resolve();
            else call.reject("startup theme could not be saved");
        });
    }
}
