import { Capacitor } from '@capacitor/core';
import { platform } from '@/platform';

/** Whether this phone's WebView answers preview addresses: Android's does (GuguPreviewOrigins.java), an iPhone's does not. */
export const phonePreviewOrigins = () => platform.kind === 'capacitor' && Capacitor.isPluginAvailable('GuguPreviewOrigins');
