package com.mixpush.core;

import android.content.Context;

public abstract class MixPushReceiver {
    /**
     * 通知栏推送SDK注册成功回调
     */
    public abstract void onRegisterSucceed(Context context, MixPushPlatform platform);
}
