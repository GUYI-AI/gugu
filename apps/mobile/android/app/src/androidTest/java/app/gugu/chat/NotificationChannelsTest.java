package app.gugu.chat;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = Build.VERSION_CODES.O)
public class NotificationChannelsTest {
    @Test
    public void soundOffKeepsAnInterruptiveVibratingChannel() {
        NotificationChannel channel = GuguNotificationChannelsPlugin.quietChannel("Silent alerts");

        assertNotEquals("gugu-alerts-quiet", channel.getId());
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channel.getImportance());
        assertTrue(channel.shouldVibrate());
        assertNull(channel.getSound());
    }

    @Test
    public void tidyRenamesKeepingWhatWasChosenAndDropsRetiredCategories() throws JSONException {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("tidy-test", "Old name", NotificationManager.IMPORTANCE_LOW));
        manager.createNotificationChannel(new NotificationChannel("tidy-test-retired", "Retired", NotificationManager.IMPORTANCE_LOW));

        GuguNotificationChannelsPlugin.tidy(manager,
                new JSONArray()
                        .put(new JSONObject().put("id", "tidy-test").put("name", "New name"))
                        .put(new JSONObject().put("id", "tidy-test-absent").put("name", "Never made")),
                new JSONArray().put("tidy-test-retired"));

        assertEquals("New name", manager.getNotificationChannel("tidy-test").getName().toString());
        assertEquals(NotificationManager.IMPORTANCE_LOW, manager.getNotificationChannel("tidy-test").getImportance());
        assertNull(manager.getNotificationChannel("tidy-test-absent"));
        assertNull(manager.getNotificationChannel("tidy-test-retired"));
        manager.deleteNotificationChannel("tidy-test");
    }
}
