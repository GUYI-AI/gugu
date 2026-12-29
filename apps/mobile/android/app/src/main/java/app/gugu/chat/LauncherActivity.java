package app.gugu.chat;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * Android can finish a running task whose launcher alias is disabled, even with DONT_KILL_APP.
 * Keep the alias in a separate short-lived task. The app itself always runs as MainActivity.
 */
public final class LauncherActivity extends Activity {
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Do not forward extras or a URI from the exported launcher alias.
        startActivity(new Intent(this, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finish();
    }
}
