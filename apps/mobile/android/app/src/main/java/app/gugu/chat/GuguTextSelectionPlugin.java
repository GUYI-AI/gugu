package app.gugu.chat;

import android.app.Dialog;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.icu.text.BreakIterator;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.ActionMode;
import android.view.KeyEvent;
import android.view.Menu;
import android.view.MenuItem;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import org.json.JSONException;
import org.json.JSONObject;

import com.getcapacitor.Plugin;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * A real selectable TextView owns the highlight, handles, action mode and clipboard. With a comment label the action mode
 * also offers Comment: pressed, the page closes and the call resolves with the selected words ({ comment }).
 *
 * <p>The page closes on a tap outside the message's bubble, on Back, and after Copy, Share or Comment. Taps inside the bubble
 * are the system's: an action mode that ends because a tap moved the selection leaves the page open.
 */
@CapacitorPlugin(name = "GuguTextSelection")
public class GuguTextSelectionPlugin extends Plugin {
    private static final int COMMENT = 0x67756775;
    private Dialog dialog;
    private PluginCall pending;
    private String selectionId;
    private String comment;

    @PluginMethod
    public void open(PluginCall call) {
        String id = call.getString("id"), text = call.getString("text");
        Integer start = call.getInt("start"), end = call.getInt("end");
        String title = call.getString("title"), closeLabel = call.getString("closeLabel"), commentLabel = call.getString("commentLabel");
        JSObject appearance = call.getObject("appearance");
        final NativeRichText rich;
        try { rich = new NativeRichText(text, call.getArray("runs"), call.getArray("paragraphs"), call.getArray("blocks")); }
        catch (JSONException error) { call.reject("Invalid rich text selection", error); return; }
        JSONObject bubble = appearance == null ? null : appearance.optJSONObject("bubble");
        JSONObject clip = appearance == null ? null : appearance.optJSONObject("clip");
        if (id == null || id.isEmpty() || title == null || closeLabel == null || start == null || end == null
                || !NativeTextRange.valid(text, start, end) || bubble == null || clip == null
                || appearance.optDouble("viewportWidth", 0) <= 0 || appearance.optDouble("width", 0) <= 0
                || appearance.optDouble("height", 0) <= 0) { call.reject("Invalid text selection"); return; }
        getActivity().runOnUiThread(() -> {
            if (dialog != null) { call.reject("Text selection is already open"); return; }
            boolean dark = Boolean.TRUE.equals(call.getBoolean("dark"));
            Dialog page = new Dialog(getActivity(), dark ? R.style.GuguTextSelectionOverlayDark : R.style.GuguTextSelectionOverlay);
            dialog = page; pending = call; selectionId = id; comment = null;
            FrameLayout root = new FrameLayout(page.getContext()) {
                // Back before Android 13 is a key. Ahead of the TextView, which would spend it on its action mode.
                @Override public boolean dispatchKeyEventPreIme(KeyEvent event) {
                    if (event.getKeyCode() != KeyEvent.KEYCODE_BACK) return super.dispatchKeyEventPreIme(event);
                    if (event.getAction() == KeyEvent.ACTION_UP) page.dismiss();
                    return true;
                }
                // A press on the title or the composer is outside, also where text that is cut off there lies beneath it.
                @Override public boolean onInterceptTouchEvent(MotionEvent event) {
                    return event.getActionMasked() == MotionEvent.ACTION_DOWN
                            && (event.getY() < getPaddingTop() || event.getY() >= getHeight() - getPaddingBottom());
                }
            };
            root.setOnClickListener(view -> page.dismiss());
            // From Android 13 Back is a callback, and the TextView registers one for its action mode: outrank it, so one Back leaves.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                page.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, page::dismiss);
            }
            float scale = getBridge().getWebView().getWidth() / (float) appearance.optDouble("viewportWidth");
            NativeRichTextView body = new NativeRichTextView(page.getContext());
            body.setTextIsSelectable(true);
            body.setTextSize(TypedValue.COMPLEX_UNIT_PX, (float) appearance.optDouble("fontSize", 16) * scale);
            body.setTextColor(Color.parseColor(appearance.optString("color", dark ? "#ffffff" : "#181818")));
            body.setIncludeFontPadding(false);
            // A line stands by its own font, as on the page, not by the taller one another script falls back to.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) body.setFallbackLineSpacing(false);
            body.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG);
            body.setPadding(0, 0, 0, 0);
            try { rich.apply(body, scale); }
            catch (JSONException error) {
                dialog = null; pending = null; selectionId = null;
                call.reject("Cannot style native text selection", error); return;
            }
            body.setCustomSelectionActionModeCallback(new ActionMode.Callback() {
                private boolean leaving;
                @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                    if (commentLabel != null && !commentLabel.isEmpty()) menu.add(Menu.NONE, COMMENT, 0, commentLabel);
                    return true;
                }
                @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) { return false; }
                @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                    if (item.getItemId() != COMMENT) {
                        leaving = item.getItemId() == android.R.id.copy || item.getItemId() == android.R.id.shareText;
                        return false;
                    }
                    leaving = true;
                    int from = Math.min(body.getSelectionStart(), body.getSelectionEnd()), to = Math.max(body.getSelectionStart(), body.getSelectionEnd());
                    if (from >= 0 && to > from) comment = body.getText().subSequence(from, to).toString();
                    mode.finish();
                    return true;
                }
                @Override public void onDestroyActionMode(ActionMode mode) { if (leaving) body.post(page::dismiss); }
            });
            FrameLayout.LayoutParams placement = placement(appearance, scale);
            body.setVerticalScrollBarEnabled(true);
            // The bubble around the text (name, quote, padding, time) still shows through: its taps are not "outside".
            View surround = new View(page.getContext());
            surround.setClickable(true);
            surround.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            FrameLayout.LayoutParams around = placement(bubble, scale);
            // The message shows only where the chat shows it: not over the title above or the composer below. That is the
            // root's padding, which cuts what is drawn; in a smaller parent Android would drop a handle left beyond it.
            FrameLayout.LayoutParams visible = placement(clip, scale);
            for (FrameLayout.LayoutParams inside : new FrameLayout.LayoutParams[]{placement, around}) {
                inside.leftMargin -= visible.leftMargin;
                inside.topMargin -= visible.topMargin;
            }
            root.setPadding(visible.leftMargin, visible.topMargin, 0, 0);
            root.addView(surround, around);
            root.addView(body, placement);
            page.setContentView(root);
            page.setOnDismissListener(ignored -> finish(id));
            body.getViewTreeObserver().addOnGlobalLayoutListener(new ViewTreeObserver.OnGlobalLayoutListener() {
                private boolean positioned;
                @Override public void onGlobalLayout() {
                    if (body.getLayout() == null || !page.isShowing()) return;
                    if (!positioned) {
                        int[] webOrigin = new int[2], nativeOrigin = new int[2];
                        getBridge().getWebView().getLocationOnScreen(webOrigin);
                        root.getLocationOnScreen(nativeOrigin);
                        int left = visible.leftMargin + webOrigin[0] - nativeOrigin[0], top = visible.topMargin + webOrigin[1] - nativeOrigin[1];
                        positioned = true;
                        root.setPadding(left, top, root.getWidth() - left - visible.width, root.getHeight() - top - visible.height);
                        return;
                    }
                    body.getViewTreeObserver().removeOnGlobalLayoutListener(this);
                    body.requestFocus();
                    int selectionStart = start;
                    int selectionEnd = end;
                    // Some Android WebViews segment Han words one character at a time. Use the system dictionary.
                    if (text.codePointCount(start, end) == 1 && Character.UnicodeScript.of(text.codePointAt(start)) == Character.UnicodeScript.HAN) {
                        BreakIterator words = BreakIterator.getWordInstance(body.getTextLocale());
                        words.setText(text);
                        int wordStart = words.preceding(end);
                        int wordEnd = words.following(start);
                        if (wordStart <= start && wordEnd >= end && NativeTextRange.valid(text, wordStart, wordEnd)) {
                            selectionStart = wordStart;
                            selectionEnd = wordEnd;
                        }
                    }
                    body.scrollToPlace(selectionStart);
                    Bundle arguments = new Bundle();
                    arguments.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, selectionStart);
                    arguments.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, selectionEnd);
                    // This public TextView action starts the system selection action mode as well as setting its range.
                    if (!body.performAccessibilityAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, arguments)) {
                        pending = null;
                        call.reject("Native text selection unavailable");
                        page.dismiss();
                    }
                }
            });
            page.show();
            Window window = page.getWindow();
            if (window != null) {
                window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
                window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
                window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND);
                window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS | android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
                window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                window.setWindowAnimations(0);
                MobileShellChrome.applyTo(window, dark);
                window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            }
        });
    }

    /** A web rectangle (CSS pixels) as a layout in the page. */
    private static FrameLayout.LayoutParams placement(JSONObject rect, float scale) {
        FrameLayout.LayoutParams layout = new FrameLayout.LayoutParams(
                Math.round((float) rect.optDouble("width") * scale),
                Math.max(1, Math.round((float) rect.optDouble("height") * scale)));
        layout.leftMargin = Math.round((float) rect.optDouble("x") * scale);
        layout.topMargin = Math.round((float) rect.optDouble("y") * scale);
        return layout;
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (dialog != null && selectionId != null && selectionId.equals(call.getString("id"))) dialog.dismiss();
            call.resolve();
        });
    }

    private void finish(String id) {
        if (!id.equals(selectionId)) return;
        PluginCall completion = pending;
        String words = comment;
        dialog = null; pending = null; selectionId = null; comment = null;
        if (completion == null) return;
        if (words == null) { completion.resolve(); return; }
        JSObject result = new JSObject();
        result.put("comment", words);
        completion.resolve(result);
    }

    @Override protected void handleOnDestroy() {
        if (dialog != null) getActivity().runOnUiThread(() -> { if (dialog != null) dialog.dismiss(); });
        super.handleOnDestroy();
    }
}
