package app.gugu.chat;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class PickerQueueTest {
    @Test
    public void oneScreenAtATimeInTheOrderAsked() {
        List<String> opened = new ArrayList<>();
        PickerQueue<String> queue = new PickerQueue<>(opened::add);
        queue.ask("a");
        queue.ask("b");
        queue.ask("c");
        assertEquals(Arrays.asList("a"), opened);
        queue.closed();
        assertEquals(Arrays.asList("a", "b"), opened);
        queue.closed();
        queue.closed();
        assertEquals(Arrays.asList("a", "b", "c"), opened);
        queue.ask("d");
        assertEquals(Arrays.asList("a", "b", "c", "d"), opened);
    }

    @Test
    public void aScreenThatCannotOpenGivesItsTurnToTheNext() {
        List<String> opened = new ArrayList<>();
        List<PickerQueue<String>> queue = new ArrayList<>();
        queue.add(new PickerQueue<>(save -> {
            opened.add(save);
            if (save.equals("b")) queue.get(0).closed();
        }));
        queue.get(0).ask("a");
        queue.get(0).ask("b");
        queue.get(0).ask("c");
        queue.get(0).closed();
        assertEquals(Arrays.asList("a", "b", "c"), opened);
    }
}
