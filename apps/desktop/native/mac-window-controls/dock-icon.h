#pragma once
#import <AppKit/AppKit.h>

// Both the app and the system's Dock plug-in host use the installed app's identity.
// This is a projection of the last applied choice, never an image or an external path.
static NSURL *GuguDockSelection(NSBundle *app) {
  NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory
                                                       inDomains:NSUserDomainMask].firstObject;
  if (!app.bundleIdentifier.length) return nil;
  return [[support URLByAppendingPathComponent:app.bundleIdentifier isDirectory:YES]
                   URLByAppendingPathComponent:@"dock-icon-id"];
}

static BOOL GuguDockIdentifier(NSString *key) {
  if (!key.length || key.length > 32 || [key isEqualToString:@"auto"]) return NO;
  return [key rangeOfString:@"^[a-z][a-z0-9]*$" options:NSRegularExpressionSearch].length == key.length;
}

// The common artwork is opaque and full bleed. Draw it on the same inset canvas
// in both processes so a running icon and a pinned icon have identical geometry.
static NSImage *GuguDockImage(NSBundle *app, NSString *key) {
  if (!GuguDockIdentifier(key)) return nil;
  NSURL *directory = [app.resourceURL URLByAppendingPathComponent:@"application-icons" isDirectory:YES];
  NSURL *url = [key isEqualToString:@"default"]
    ? [app.resourceURL URLByAppendingPathComponent:@"icon.icns"]
    : [directory URLByAppendingPathComponent:[key stringByAppendingString:@".png"]];
  NSImage *source = [[NSImage alloc] initWithContentsOfURL:url];
  if (!source.valid) return nil;
  return [NSImage imageWithSize:NSMakeSize(512, 512) flipped:NO drawingHandler:^BOOL(NSRect rect) {
    NSRect face = NSInsetRect(rect, 50, 50);
    [[NSBezierPath bezierPathWithRoundedRect:face xRadius:92 yRadius:92] addClip];
    [source drawInRect:face];
    return YES;
  }];
}
