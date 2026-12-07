# R8 shrinks the libraries; our own classes and the push providers stay whole.
# Our code is small and reaches itself through Capacitor (plugin classes, @PluginMethod), the WebView bridge and
# Class.forName (GuguAndroidPushPlugin loads com.mixpush.fcm.FcmPushProvider by name).
-keep class app.gugu.chat.** { *; }
-keep class com.mixpush.** { *; }
# Beta builds add FCM (mixpush-fcm): Firebase Messaging builds its service and messages reflectively.
-keep class com.google.firebase.messaging.** { *; }
# Capacitor reads @CapacitorPlugin (its permission aliases) and @PluginMethod reflectively at run time: without the
# annotations every plugin's checkPermissions throws (seen: LocalNotifications NPE in Plugin.getPermissionStates).
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,AnnotationDefault
-keep class com.getcapacitor.** { *; }
