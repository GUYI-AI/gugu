#import "dock-icon.h"
#import <objc/runtime.h>
#include <node_api.h>
#include <sys/sysctl.h>
#include <cerrno>
#include <unistd.h>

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

// Chromium's own ways of making a view's tracking area: its content view, and BaseView under each page.
@interface NSView (GuguChromiumTracking)
- (void)updateCursorTrackingArea;
- (void)disableTracking;
- (void)enableTracking;
@end

// AppKit stops delivering mouse moves to a tracking area once NSWindowStyleMaskTitled has been removed or put back
// with the pointer over the window (electron/electron#54816). A new area restores them; adding the same object back
// does not. Each view makes its own: Chromium holds the area, and the area alone keeps its event target alive.
static void RenewTrackingAreas(NSView* view) {
  if (view.trackingAreas.count) {
    if ([view respondsToSelector:@selector(updateCursorTrackingArea)]) {
      [view updateCursorTrackingArea];
    } else if ([view respondsToSelector:@selector(enableTracking)]) {
      [view disableTracking];
      [view enableTracking];
    }
  }
  for (NSView* child in view.subviews) RenewTrackingAreas(child);
}

static napi_value RebuildTrackingAreas(napi_env env, napi_callback_info info) {
  napi_value arg;
  size_t count = 1;
  void* data;
  size_t length;
  if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_buffer_info(env, arg, &data, &length) != napi_ok || length != sizeof(void*)) return nullptr;

  @autoreleasepool {
    void* handle;
    memcpy(&handle, data, sizeof(handle));
    RenewTrackingAreas((__bridge NSView*)handle);
  }
  return nullptr;
}

// A dispatch process source delivers the kqueue EVFILT_PROC / NOTE_EXIT event.
// Cancellation waits for the event handler before releasing its thread-safe function.
struct Observer {
  dispatch_source_t source;
};

static void Stop(Observer* observer) {
  if (!observer->source) return;
  dispatch_source_cancel(observer->source);
  observer->source = nil;
}

static napi_value Unsubscribe(napi_env env, napi_callback_info info) {
  void* data = nullptr;
  napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data);
  Stop(static_cast<Observer*>(data));
  return nullptr;
}

static void Release(napi_env, void* data, void*) {
  Observer* observer = static_cast<Observer*>(data);
  Stop(observer);
  delete observer;
}

static napi_value ObserveExit(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2];
  int32_t pid;
  napi_valuetype type;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
      napi_get_value_int32(env, args[0], &pid) != napi_ok || pid <= 0 ||
      napi_typeof(env, args[1], &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, nullptr, "Expected a PID and an exit callback");
    return nullptr;
  }
  dispatch_source_t source = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC,
    static_cast<uintptr_t>(pid), DISPATCH_PROC_EXIT, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
  if (!source) {
    napi_throw_error(env, nullptr, "Cannot observe process exit");
    return nullptr;
  }
  napi_value name, close;
  napi_threadsafe_function signal;
  napi_create_string_utf8(env, "daemonExit", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, args[1], nullptr, name, 1, 1,
      nullptr, nullptr, nullptr, nullptr, &signal) != napi_ok) {
    dispatch_source_cancel(source);
    dispatch_resume(source);
    napi_throw_error(env, nullptr, "Cannot queue exit callback");
    return nullptr;
  }
  dispatch_source_set_event_handler(source, ^{
    napi_call_threadsafe_function(signal, nullptr, napi_tsfn_nonblocking);
  });
  dispatch_source_set_cancel_handler(source, ^{
    napi_release_threadsafe_function(signal, napi_tsfn_release);
  });
  dispatch_resume(source);
  Observer* observer = new Observer{source};
  if (napi_create_function(env, "unsubscribe", NAPI_AUTO_LENGTH, Unsubscribe, observer, &close) != napi_ok ||
      napi_add_finalizer(env, close, observer, Release, nullptr, nullptr) != napi_ok) {
    Release(env, observer, nullptr);
    napi_throw_error(env, nullptr, "Cannot own exit observer");
    return nullptr;
  }
  return close;
}

// Return null only when the observed daemon is gone. Surface access failures to the worker.
static napi_value DaemonStart(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg, result;
  int32_t pid;
  if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok ||
      count != 1 || napi_get_value_int32(env, arg, &pid) != napi_ok || pid <= 0) {
    napi_throw_type_error(env, nullptr, "Expected the fseventsd PID");
    return nullptr;
  }
  int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
  struct kinfo_proc proc = {};
  size_t size = sizeof(proc);
  if (sysctl(mib, 4, &proc, &size, nullptr, 0) < 0 && errno != ESRCH) {
    napi_throw_error(env, nullptr, strerror(errno));
    return nullptr;
  }
  const auto& process = proc.kp_proc;
  if (!size || process.p_pid != pid || strcmp(process.p_comm, "fseventsd") != 0) {
    napi_get_null(env, &result);
  } else {
    const timeval birth = process.p_starttime;
    napi_create_double(env, birth.tv_sec * 1000.0 + birth.tv_usec / 1000.0, &result);
  }
  return result;
}

static napi_value SetApplicationIcon(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value arg, result;
    size_t argc = 1, length = 0;
    char data[34];
    if (!NSThread.isMainThread || !NSApp || napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok ||
        argc != 1 || napi_get_value_string_utf8(env, arg, data, sizeof(data), &length) != napi_ok || length > 32) {
      napi_throw_type_error(env, nullptr, "Expected a Dock icon ID on the app main thread");
      return nullptr;
    }
    NSString *key = [[NSString alloc] initWithBytes:data length:length encoding:NSASCIIStringEncoding];
    NSBundle *app = NSBundle.mainBundle;
    NSURL *selection = GuguDockSelection(app);
    BOOL reset = [key isEqualToString:@"default"];
    if (!selection || !GuguDockIdentifier(key) || (!reset && ![app objectForInfoDictionaryKey:@"NSDockTilePlugIn"])) {
      napi_throw_error(env, nullptr, "Invalid Dock icon selection or missing plug-in");
      return nullptr;
    }
    static NSString *applied;
    napi_get_undefined(env, &result);
    if ([key isEqualToString:applied]) return result;
    if (reset) {
      // An upgrade may drop all icons and the plug-in. Clear only our single
      // marker, never a directory, and create nothing on a stock installation.
      if (applied || [NSFileManager.defaultManager fileExistsAtPath:selection.path]) {
        // nil can expose the old plug-in tile until quit. Use the original icon
        // that afterPack ships, without a second layer of Finder decoration.
        NSImage *original = GuguDockImage(app, key);
        if (!original) {
          napi_throw_error(env, nullptr, "Cannot load the installed application icon");
          return nullptr;
        }
        if (unlink(selection.fileSystemRepresentation) != 0 && errno != ENOENT) {
          napi_throw_error(env, nullptr, strerror(errno));
          return nullptr;
        }
        NSApp.applicationIconImage = original;
      }
    } else {
      NSImage *image = GuguDockImage(app, key);
      if (!image) {
        napi_throw_error(env, nullptr, "Cannot load bundled Dock icon");
        return nullptr;
      }
      NSError *error = nil;
      if (![NSFileManager.defaultManager createDirectoryAtURL:selection.URLByDeletingLastPathComponent
              withIntermediateDirectories:YES attributes:nil error:&error] ||
          ![key writeToURL:selection atomically:YES encoding:NSASCIIStringEncoding error:&error]) {
        napi_throw_error(env, nullptr, error.localizedDescription.UTF8String);
        return nullptr;
      }
      NSApp.applicationIconImage = image;
    }
    applied = key;
    return result;
  }
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value setter;
  napi_create_function(env, "setApplicationIcon", NAPI_AUTO_LENGTH, SetApplicationIcon, nullptr, &setter);
  napi_set_named_property(env, exports, "setApplicationIcon", setter);
  napi_create_function(env, "setSpacing", NAPI_AUTO_LENGTH, SetSpacing, nullptr, &setter);
  napi_set_named_property(env, exports, "setSpacing", setter);
  napi_create_function(env, "rebuildTrackingAreas", NAPI_AUTO_LENGTH, RebuildTrackingAreas, nullptr, &setter);
  napi_set_named_property(env, exports, "rebuildTrackingAreas", setter);
  napi_value observer;
  napi_create_function(env, "observeExit", NAPI_AUTO_LENGTH, ObserveExit, nullptr, &observer);
  napi_set_named_property(env, exports, "observeExit", observer);
  napi_create_function(env, "daemonStart", NAPI_AUTO_LENGTH, DaemonStart, nullptr, &observer);
  napi_set_named_property(env, exports, "daemonStart", observer);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
