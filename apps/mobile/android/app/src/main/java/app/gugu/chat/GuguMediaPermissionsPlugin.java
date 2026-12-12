package app.gugu.chat;

import android.Manifest;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/** Read/request Android microphone and camera permission without opening either device. */
@CapacitorPlugin(name = "GuguMediaPermissions", permissions = {
    @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
    @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
})
public class GuguMediaPermissionsPlugin extends Plugin {}
