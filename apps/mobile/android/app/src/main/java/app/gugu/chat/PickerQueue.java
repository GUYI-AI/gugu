package app.gugu.chat;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.function.Consumer;

/**
 * @@@one-picker - One save screen at a time. A plugin's activity result goes to the last call that asked for one, so a second
 * screen opened over the first takes the first one's answer away: its file stays empty and its call never ends. Main thread.
 */
final class PickerQueue<T> {
    private final Deque<T> asked = new ArrayDeque<>();
    private final Consumer<T> open;

    PickerQueue(Consumer<T> open) {
        this.open = open;
    }

    void ask(T save) {
        asked.add(save);
        if (asked.size() == 1) open.accept(save);
    }

    /** The screen that was up is gone: the next one's turn. */
    void closed() {
        asked.poll();
        T next = asked.peek();
        if (next != null) open.accept(next);
    }
}
