#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <node_api.h>

// The handle comes from BrowserWindow.getNativeWindowHandle() in Electron's main process.
static napi_value SetSpacing(napi_env env, napi_callback_info info) {
  napi_value args[3];
  size_t count = 3;
  void* data;
  size_t length;
  double margin, reduction;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3 ||
      napi_get_buffer_info(env, args[0], &data, &length) != napi_ok || length != sizeof(void*) ||
      napi_get_value_double(env, args[1], &margin) != napi_ok ||
      napi_get_value_double(env, args[2], &reduction) != napi_ok) return nullptr;

  @autoreleasepool {
    void* handle;
    memcpy(&handle, data, sizeof(handle));
    NSWindow* window = [(__bridge NSView*)handle window];
    NSButton* close = [window standardWindowButton:NSWindowCloseButton];
    NSButton* mini = [window standardWindowButton:NSWindowMiniaturizeButton];
    NSButton* zoom = [window standardWindowButton:NSWindowZoomButton];
    NSView* container = close.superview;
    if (!container || mini.superview != container || zoom.superview != container) return nullptr;

    BOOL rtl = NSMinX(close.frame) > NSMinX(zoom.frame);
    NSButton* left = rtl ? zoom : close;
    NSButton* right = rtl ? close : zoom;
    // Electron redraws its title bar using the current spacing. Remember the original
    // spacing so a native redraw or a change of sidebar direction is reversible.
    static char originalGapKey;
    NSNumber* originalGap = objc_getAssociatedObject(mini, &originalGapKey);
    if (!originalGap) {
      originalGap = @(NSMinX(mini.frame) - NSMaxX(left.frame));
      objc_setAssociatedObject(mini, &originalGapKey, originalGap, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    const CGFloat gap = originalGap.doubleValue;
    const CGFloat trim = MIN(MAX(0, reduction), MAX(0, gap - 1));
    const CGFloat stockWidth = NSWidth(left.frame) + NSWidth(mini.frame) + NSWidth(right.frame) + 2 * gap;
    CGFloat x = (rtl ? NSWidth(window.frame) - margin - stockWidth : margin) + trim;
    for (NSButton* button in @[left, mini, right]) {
      [button setFrameOrigin:NSMakePoint(x, NSMinY(button.frame))];
      x += NSWidth(button.frame) + gap - trim;
    }
  }
  return nullptr;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value setter;
  napi_create_function(env, "setSpacing", NAPI_AUTO_LENGTH, SetSpacing, nullptr, &setter);
  napi_set_named_property(env, exports, "setSpacing", setter);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
