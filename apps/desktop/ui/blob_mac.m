// What the Mac app needs of its window that Blood's UI does not have. `shell_mac.m` includes this file, because it adds
// to the view there. The app calls the functions, and `blob_ring` wakes it when there is something to read.
#import <WebKit/WebKit.h>

extern void blob_ring(void);

// Read by the app, which lays its header out differently with no traffic lights.
static uint32_t g_blob_fullscreen = 0;
uint32_t blob_fullscreen(void) { return g_blob_fullscreen; }

// Files dragged over the window, for the app to read once the bell has rung.
static uint8_t g_drag[65536];
static size_t g_drag_len = 0;

uint64_t blob_dragged(uint8_t *out, uint64_t cap) {
    size_t n = g_drag_len;
    g_drag_len = 0;
    if (n == 0 || n > cap) return 0;
    memcpy(out, g_drag, n);
    return n;
}

static double g_pinch = 1;

uint32_t blob_pinched(void) {
    double by = g_pinch;
    g_pinch = 1;
    return (uint32_t)(by * 1000 + 0.5);
}

static NSArray<NSURL *> *dragged_files(id<NSDraggingInfo> info) {
    return [info.draggingPasteboard readObjectsForClasses:@[[NSURL class]]
                                                  options:@{ NSPasteboardURLReadingFileURLsOnlyKey : @YES }];
}

@implementation UiMetalView (Blob)
- (void)magnifyWithEvent:(NSEvent *)event {
    g_pinch = fmin(20, fmax(0.05, g_pinch * (1 + event.magnification)));
    blob_ring();
}

- (void)reportDrag:(id<NSDraggingInfo>)info kind:(char)kind files:(NSArray<NSURL *> *)files {
    NSPoint at = [self convertPoint:info.draggingLocation fromView:nil];
    NSMutableString *report = [NSMutableString stringWithFormat:@"%c %d %d", kind, (int)at.x,
                               (int)(self.isFlipped ? at.y : self.bounds.size.height - at.y)];
    for (NSURL *file in files) if (file.path) [report appendFormat:@"\n%@", file.path];
    NSData *bytes = [report dataUsingEncoding:NSUTF8StringEncoding];
    if (bytes.length > sizeof(g_drag)) return;
    memcpy(g_drag, bytes.bytes, bytes.length);
    g_drag_len = bytes.length;
    blob_ring();
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)info {
    if (dragged_files(info).count == 0) return NSDragOperationNone;
    [self reportDrag:info kind:'O' files:nil];
    return NSDragOperationCopy;
}
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)info { return [self draggingEntered:info]; }
- (void)draggingExited:(id<NSDraggingInfo>)info { [self reportDrag:info kind:'L' files:nil]; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)info {
    NSArray<NSURL *> *files = dragged_files(info);
    [self reportDrag:info kind:'D' files:files];
    return files.count > 0;
}
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    [self registerForDraggedTypes:@[ NSPasteboardTypeFileURL ]];
}
@end

// The menu bar's icon, for the server this Mac runs. The app says what it shows, and reads which
// item was chosen once the bell has rung.
@interface BlobMenu : NSObject <NSMenuDelegate>
@property (nonatomic, strong) NSStatusItem *item;
@property (nonatomic, strong) NSMenuItem *state;
@property (nonatomic, strong) NSMenuItem *action;
@end
static BlobMenu *g_blob_menu = nil;
static uint32_t g_blob_menu_chosen = 0;

static NSImage *blob_menu_image(void) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(18, 18) flipped:YES drawingHandler:^BOOL(NSRect rect) {
        (void)rect;
        // The path of icon.svg.
        static const double c[][6] = {
            {55.7, -49.6, 64, -35.5, 68.6, -20.1}, {73.3, -4.7, 74.2, 12, 67.9, 25.3}, {61.6, 38.6, 48, 48.6, 33.2, 56.4},
            {18.4, 64.2, 2.3, 69.8, -14.4, 69.4}, {-31.1, 68.9, -48.3, 62.3, -58.6, 49.8}, {-68.9, 37.3, -72.2, 18.6, -70.8, 1.4},
            {-69.4, -15.8, -63.3, -31.6, -52.6, -41.4}, {-41.9, -51.2, -26.6, -55, -11.9, -61.8}, {2.8, -68.6, 31.5, -68.2, 43.6, -58.9},
        };
        NSBezierPath *path = [NSBezierPath bezierPath];
        [path moveToPoint:NSMakePoint(43.6, -58.9)];
        for (size_t i = 0; i < sizeof(c) / sizeof(c[0]); i++)
            [path curveToPoint:NSMakePoint(c[i][4], c[i][5]) controlPoint1:NSMakePoint(c[i][0], c[i][1]) controlPoint2:NSMakePoint(c[i][2], c[i][3])];
        [path closePath];
        NSAffineTransform *fit = [NSAffineTransform transform];
        [fit translateXBy:9 yBy:9];
        [fit scaleBy:0.105];
        [path transformUsingAffineTransform:fit];
        [NSColor.blackColor setFill];
        [path fill];
        return YES;
    }];
    image.template = YES;
    return image;
}

@implementation BlobMenu
- (void)choose:(uint32_t)what {
    g_blob_menu_chosen = what;
    blob_ring();
}
- (void)menuWillOpen:(NSMenu *)menu { (void)menu; [self choose:1]; }
- (void)act:(id)sender { (void)sender; [self choose:2]; }
- (void)open:(id)sender {
    (void)sender;
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp unhide:nil];
    [NSApp activateIgnoringOtherApps:YES];
}
- (void)quit:(id)sender { (void)sender; [self choose:3]; }
@end

@interface BlobChoice : NSObject
@property (nonatomic) uint32_t chosen;
@end
@implementation BlobChoice
- (void)choose:(NSMenuItem *)item { self.chosen = (uint32_t)item.tag; }
@end

// Shows a menu of `lines` at the pointer and waits: the line chosen, from 1, or 0.
uint32_t blob_context_menu(const uint8_t *lines, uint64_t len) {
    @autoreleasepool {
        BlobChoice *choice = [BlobChoice new];
        NSMenu *menu = [NSMenu new];
        NSString *all = [[NSString alloc] initWithBytes:lines length:len encoding:NSUTF8StringEncoding];
        for (NSString *line in [all componentsSeparatedByString:@"\n"]) {
            NSMenuItem *item = [menu addItemWithTitle:line action:@selector(choose:) keyEquivalent:@""];
            item.target = choice;
            item.tag = menu.numberOfItems;
        }
        [menu popUpMenuPositioningItem:nil atLocation:NSEvent.mouseLocation inView:nil];
        return choice.chosen;
    }
}

// A file shown as a web page beside what the app draws. It keeps nothing, holds no sign-in, and its links open in the
// browser.
@interface BlobWebView : WKWebView
@end
@implementation BlobWebView
// Files dropped on the page are the app's, as anywhere else in the window.
- (UiMetalView *)drawn {
    for (NSView *v in self.superview.subviews) if ([v isMemberOfClass:UiMetalView.class]) return (UiMetalView *)v;
    return nil;
}
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)info { return [[self drawn] draggingEntered:info]; }
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)info { return [[self drawn] draggingUpdated:info]; }
- (void)draggingExited:(id<NSDraggingInfo>)info { [[self drawn] draggingExited:info]; }
- (BOOL)prepareForDragOperation:(id<NSDraggingInfo>)info { (void)info; return YES; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)info { return [[self drawn] performDragOperation:info]; }
- (void)concludeDragOperation:(id<NSDraggingInfo>)info { (void)info; }
@end

@interface BlobPage : NSObject <WKNavigationDelegate, WKUIDelegate>
@property (nonatomic, strong) WKWebView *view;
@end
static BlobPage *g_blob_page = nil;

static void blob_page_link(NSURL *url) {
    NSString *scheme = url.scheme.lowercaseString;
    if ([@[ @"http", @"https", @"mailto" ] containsObject:scheme ?: @""]) [NSWorkspace.sharedWorkspace openURL:url];
}

@implementation BlobPage
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
                                                  decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    (void)view;
    BOOL is_link = action.navigationType == WKNavigationTypeLinkActivated;
    BOOL stays = [action.request.URL.scheme isEqualToString:@"about"] || (action.targetFrame && !action.targetFrame.isMainFrame && !is_link);
    if (!stays && is_link) blob_page_link(action.request.URL);
    decide(stays ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (WKWebView *)webView:(WKWebView *)view createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
           forNavigationAction:(WKNavigationAction *)action
                windowFeatures:(WKWindowFeatures *)features {
    (void)view; (void)configuration; (void)features;
    if (action.navigationType == WKNavigationTypeLinkActivated) blob_page_link(action.request.URL);
    return nil;
}
@end

// Loads `data` for `blob_page_place` to show: HTML, or a PDF. Nothing takes the page away.
void blob_page(const uint8_t *data, uint64_t len, uint32_t is_pdf) {
    @autoreleasepool {
        [g_blob_page.view removeFromSuperview];
        g_blob_page = nil;
        if (len == 0) return;
        WKWebViewConfiguration *setup = [WKWebViewConfiguration new];
        setup.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        setup.preferences.javaScriptCanOpenWindowsAutomatically = NO;
        BlobPage *page = [BlobPage new];
        page.view = [[BlobWebView alloc] initWithFrame:NSZeroRect configuration:setup];
        page.view.navigationDelegate = page;
        page.view.UIDelegate = page;
        // Follows the window while its corner is dragged, when the app's loop stands still.
        page.view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        page.view.hidden = YES;
        g_blob_page = page;
        [page.view loadData:[NSData dataWithBytes:data length:len]
                             MIMEType:is_pdf ? @"application/pdf" : @"text/html"
                characterEncodingName:@"utf-8"
                              baseURL:[NSURL URLWithString:@"about:blank"]];
    }
}

// Where the page is in the window, from its top left corner. No width hides it. `left` and `right` round its lower
// corners.
void blob_page_place(float x, float y, float w, float h, float left, float right) {
    WKWebView *view = g_blob_page.view;
    if (!view) return;
    if (!(w > 0) || !(h > 0)) {
        if (view.isHidden) return;
        // Else keys would still go to it.
        if ([view.window.firstResponder isKindOfClass:NSView.class] && [(NSView *)view.window.firstResponder isDescendantOf:view])
            [view.window makeFirstResponder:nil];
        view.hidden = YES;
        return;
    }
    if (!view.superview) {
        for (NSWindow *window in NSApp.windows) {
            for (NSView *drawn in window.contentView.subviews) {
                if (![drawn isMemberOfClass:UiMetalView.class] || [window isKindOfClass:NSPanel.class]) continue;
                [window.contentView addSubview:view positioned:NSWindowAbove relativeTo:drawn];
                break;
            }
            if (view.superview) break;
        }
        if (!view.superview) return;
    }
    NSRect at = NSMakeRect(x, view.superview.isFlipped ? y : view.superview.bounds.size.height - y - h, w, h);
    if (!NSEqualRects(view.frame, at)) view.frame = at;
    view.wantsLayer = YES;
    view.layer.masksToBounds = YES;
    view.layer.cornerRadius = fmaxf(left, right);
    view.layer.maskedCorners = (left > 0 ? kCALayerMinXMinYCorner : 0) | (right > 0 ? kCALayerMaxXMinYCorner : 0);
    view.hidden = NO;
}

// Closing the window: the Dock brings it back, or with a menu bar icon that does, and the Dock is left.
void blob_put_away(void) {
    [NSApp hide:nil];
    if (g_blob_menu) [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
}

// `text` is the state's line, then the action's; nothing takes the icon away.
void blob_menu(const uint8_t *text, uint64_t len) {
    NSString *all = [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
    NSArray<NSString *> *lines = [all componentsSeparatedByString:@"\n"];
    if (lines.count < 2) {
        if (g_blob_menu) [NSStatusBar.systemStatusBar removeStatusItem:g_blob_menu.item];
        g_blob_menu = nil;
        return;
    }
    if (!g_blob_menu) {
        BlobMenu *made = [BlobMenu new];
        made.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
        made.item.button.image = blob_menu_image();
        NSString *name = NSBundle.mainBundle.infoDictionary[@"CFBundleName"] ?: @"Blob-1";
        made.item.button.accessibilityLabel = name;
        NSMenu *menu = [NSMenu new];
        menu.autoenablesItems = NO;
        menu.delegate = made;
        made.state = [menu addItemWithTitle:@"" action:nil keyEquivalent:@""];
        made.state.enabled = NO;
        [menu addItem:NSMenuItem.separatorItem];
        [menu addItemWithTitle:[@"Open " stringByAppendingString:name] action:@selector(open:) keyEquivalent:@""].target = made;
        made.action = [menu addItemWithTitle:@"" action:@selector(act:) keyEquivalent:@""];
        made.action.target = made;
        [menu addItem:NSMenuItem.separatorItem];
        [menu addItemWithTitle:[@"Quit " stringByAppendingString:name] action:@selector(quit:) keyEquivalent:@""].target = made;
        made.item.menu = menu;
        g_blob_menu = made;
    }
    g_blob_menu.state.title = lines[0];
    g_blob_menu.action.title = lines[1];
    g_blob_menu.item.button.appearsDisabled = ![lines[0] hasPrefix:@"Running"];
}

uint32_t blob_menu_take(void) {
    uint32_t chosen = g_blob_menu_chosen;
    g_blob_menu_chosen = 0;
    return chosen;
}

// The files to attach when the clipboard is pasted, one path to a line: those copied in Finder, or a
// copied picture, which is saved as a PNG first. Nothing when it holds text.
uint64_t blob_pasted(uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        NSPasteboard *pb = NSPasteboard.generalPasteboard;
        NSMutableArray<NSString *> *paths = [NSMutableArray array];
        for (NSURL *file in [pb readObjectsForClasses:@[[NSURL class]] options:@{ NSPasteboardURLReadingFileURLsOnlyKey : @YES }])
            if (file.path) [paths addObject:file.path];
        if (paths.count == 0) {
            // A browser puts a picture's address beside it, as text.
            NSString *text = [pb stringForType:NSPasteboardTypeString];
            BOOL is_address = [text hasPrefix:@"http"] && [text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location == NSNotFound;
            if (text.length > 0 && !is_address) return 0;
            NSData *png = [pb dataForType:NSPasteboardTypePNG];
            if (!png) {
                NSData *tiff = [[NSImage alloc] initWithPasteboard:pb].TIFFRepresentation;
                if (tiff) png = [[NSBitmapImageRep imageRepWithData:tiff] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            }
            if (!png) return 0;
            NSDateFormatter *day = [NSDateFormatter new];
            day.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
            day.dateFormat = @"yyyy-MM-dd";
            NSString *folder = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"blob-1-" stringByAppendingString:NSUUID.UUID.UUIDString]];
            NSString *path = [folder stringByAppendingPathComponent:[NSString stringWithFormat:@"Image %@.png", [day stringFromDate:NSDate.date]]];
            if (![NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:nil]) return 0;
            if (![png writeToFile:path atomically:YES]) return 0;
            [paths addObject:path];
        }
        NSData *bytes = [[paths componentsJoinedByString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
        if (bytes.length > cap) return 0;
        memcpy(out, bytes.bytes, bytes.length);
        return bytes.length;
    }
}
