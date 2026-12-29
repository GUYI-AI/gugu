package app.gugu.chat;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.text.Layout;
import android.view.View;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Each paragraph's first line begins where the page's does; below lines that took more than the page's, a gap apart. */
@RunWith(AndroidJUnit4.class)
public final class NativeRichTextLayoutTest {
    private static final String LONG = "a first cell long enough to go on over a second line here\t22%";
    private static final String TEXT = "Head\tCell\n" + LONG + "\n\nAfter the table";

    private static JSONObject paragraph(int start, int end, double height, double top, double gap) throws Exception {
        return new JSONObject().put("start", start).put("end", end).put("lineHeight", height).put("top", top).put("gap", gap).put("indent", 0).put("firstLineIndent", 0);
    }

    @Test public void paragraphsBeginWhereThePageHasThem() throws Exception { lay(140, 280, 0); }

    /** The page gave the long row one line, the native layout needs two. */
    @Test public void aParagraphPushedDownKeepsItsGapAndScrollsBackToItsPlace() throws Exception { lay(68, 88 + 2 * 40 + 8 + 1, 41); }

    private void lay(double afterTop, int afterDrawn, int scrolled) throws Exception {
        int row = TEXT.indexOf(LONG), rowEnd = row + LONG.length(), after = TEXT.indexOf("After");
        JSONArray runs = new JSONArray().put(new JSONObject().put("start", 0).put("end", TEXT.length()).put("fontSize", 14).put("weight", 400)
                .put("italic", false).put("monospace", false).put("color", new JSONObject().put("red", 0).put("green", 0).put("blue", 0).put("alpha", 1)));
        JSONArray paragraphs = new JSONArray()
                .put(paragraph(0, row - 1, 20, 8, 0).put("tabs", new JSONArray().put(120)))
                .put(paragraph(row, rowEnd, 20, 44, 4))
                .put(paragraph(after, TEXT.length(), 24, afterTop, 0))
                .put(paragraph(rowEnd + 1, after, 0.5, afterTop - 0.5, 4));
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            try {
                NativeRichTextView body = new NativeRichTextView(InstrumentationRegistry.getInstrumentation().getTargetContext());
                body.setTextIsSelectable(true);
                body.setIncludeFontPadding(false);
                new NativeRichText(TEXT, runs, paragraphs, new JSONArray()).apply(body, 2f);
                body.measure(View.MeasureSpec.makeMeasureSpec(500, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY));
                body.layout(0, 0, 500, 400);
                Layout layout = body.getLayout();
                assertTrue(layout.getLineForOffset(rowEnd - 1) > layout.getLineForOffset(row));
                assertEquals(16, layout.getLineBottom(0) - 40);
                assertEquals(88, layout.getLineBottom(layout.getLineForOffset(row)) - 40);
                assertEquals(afterDrawn, layout.getLineBottom(layout.getLineForOffset(after)) - 48);
                assertEquals(240, layout.getPrimaryHorizontal(TEXT.indexOf("Cell")), 1);
                body.scrollToPlace(after);
                assertEquals(scrolled, body.getScrollY());
            } catch (Exception error) { throw new AssertionError(error); }
        });
    }
}
