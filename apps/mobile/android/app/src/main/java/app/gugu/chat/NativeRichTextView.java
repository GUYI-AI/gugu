package app.gugu.chat;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.text.Layout;
import android.text.Spanned;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Code block decoration, and a tap that leaves the selection alone. Selection highlighting and drag handles remain Android's.
 */
final class NativeRichTextView extends TextView {
    private final Paint blockPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final List<Block> blocks = new ArrayList<>();
    NativeRichTextView(Context context) { super(context); }

    // Android collapses a selection on a tap. Here a tap inside the message keeps it, so the TextView sees a cancel
    // instead of the tap's release; a long press still selects another word, and the handles are windows of their own.
    @Override public boolean onTouchEvent(MotionEvent event) {
        if (event.getActionMasked() != MotionEvent.ACTION_UP || !hasSelection()
                || event.getEventTime() - event.getDownTime() >= ViewConfiguration.getLongPressTimeout()) {
            return super.onTouchEvent(event);
        }
        MotionEvent cancel = MotionEvent.obtain(event);
        cancel.setAction(MotionEvent.ACTION_CANCEL);
        super.onTouchEvent(cancel);
        cancel.recycle();
        return true;
    }

    void setCodeBlocks(JSONArray values, float scale) throws JSONException {
        blocks.clear();
        for (int index = 0; index < values.length(); index++) blocks.add(new Block(values.getJSONObject(index), scale));
        invalidate();
    }

    private NativeRichText.Height paragraphAt(int offset) {
        return ((Spanned) getText()).getSpans(offset, offset + 1, NativeRichText.Height.class)[0];
    }

    /** Lines that broke further than the page's push the text down: scroll the paragraph at an offset back to its place there. */
    void scrollToPlace(int offset) {
        NativeRichText.Height paragraph = paragraphAt(offset);
        int top = getLayout().getLineBottom(getLayout().getLineForOffset(paragraph.from)) - paragraph.height;
        scrollTo(0, Math.max(0, top - paragraph.top));
    }

    @Override protected void onDraw(Canvas canvas) {
        Layout layout = getLayout();
        if (layout != null) {
            int saved = canvas.save();
            canvas.translate(getTotalPaddingLeft(), getTotalPaddingTop());
            for (Block block : blocks) {
                int first = layout.getLineForOffset(block.start), last = layout.getLineForOffset(block.end - 1);
                float top = layout.getLineBottom(first) - paragraphAt(block.start).height - block.top;
                float bottom = layout.getLineBottom(last) + block.bottom;
                blockPaint.setColor(block.color);
                canvas.drawRoundRect(block.left, top, getWidth() - getTotalPaddingLeft() - getTotalPaddingRight() - block.right,
                        bottom, block.radius, block.radius, blockPaint);
            }
            canvas.restoreToCount(saved);
        }
        super.onDraw(canvas);
    }

    private static final class Block {
        final int start, end, color;
        final float left, right, top, bottom, radius;
        Block(JSONObject value, float scale) throws JSONException {
            start = value.getInt("start"); end = value.getInt("end"); color = NativeRichText.color(value.getJSONObject("background"));
            left = NativeRichText.nonnegative(value, "insetLeft") * scale; right = NativeRichText.nonnegative(value, "insetRight") * scale;
            top = NativeRichText.nonnegative(value, "paddingTop") * scale; bottom = NativeRichText.nonnegative(value, "paddingBottom") * scale;
            radius = NativeRichText.nonnegative(value, "radius") * scale;
        }
    }
}
