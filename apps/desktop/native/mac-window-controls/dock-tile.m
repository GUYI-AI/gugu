#import "dock-icon.h"
#import <os/log.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

@interface GuguDockTile : NSObject <NSDockTilePlugIn>
@property(nonatomic, strong) NSDockTile *tile;
@property(nonatomic, strong) id observer;
@end

@implementation GuguDockTile

- (void)refresh {
  if (!self.tile) return;
  // The main bundle here belongs to the system host. Resolve the enclosing app
  // from Contents/PlugIns/Gugu.docktileplugin, including after an in-place update.
  NSURL *plugin = [NSBundle bundleForClass:self.class].bundleURL;
  NSURL *parent = plugin.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent;
  NSBundle *app = [NSBundle bundleWithURL:parent];
  NSURL *selection = GuguDockSelection(app);
  NSImage *image = nil;
  if (selection) {
    int fd = open(selection.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd >= 0) {
      char data[33];
      ssize_t count = read(fd, data, sizeof(data));
      close(fd);
      if (count > 0 && count < (ssize_t)sizeof(data)) {
        NSString *key = [[NSString alloc] initWithBytes:data length:count encoding:NSASCIIStringEncoding];
        image = GuguDockImage(app, key);
        if (!image && ![key isEqualToString:@"default"]) os_log_error(OS_LOG_DEFAULT, "Dock artwork unavailable");
      }
    } else if (errno != ENOENT) {
      os_log_error(OS_LOG_DEFAULT, "Cannot open Dock icon selection (%d)", errno);
    }
  }
  if (image) {
    NSImageView *view = [[NSImageView alloc] initWithFrame:(NSRect){NSZeroPoint, self.tile.size}];
    view.imageScaling = NSImageScaleProportionallyUpOrDown;
    view.image = image;
    self.tile.contentView = view;
  } else {
    self.tile.contentView = nil;
  }
  [self.tile display];
}

- (void)setDockTile:(NSDockTile *)tile {
  NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
  if (self.observer) {
    [center removeObserver:self.observer];
    self.observer = nil;
  }
  self.tile = tile;
  if (!tile) return;
  // A pinned plug-in may remain loaded throughout the application's lifetime.
  __weak GuguDockTile *weakSelf = self;
  self.observer = [center addObserverForName:NSWorkspaceDidTerminateApplicationNotification
                                     object:nil queue:NSOperationQueue.mainQueue
                                 usingBlock:^(NSNotification *note) {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if ([app.bundleIdentifier isEqualToString:GUGU_DOCK_APP_ID]) [weakSelf refresh];
  }];
  [self refresh];
}
@end
