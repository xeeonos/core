// XeeonOS Shell: the look of the XeeonOS desktop (docs/desktop.md).
//
// GNOME's own shell, with two touches (stylesheet.css only styles them):
// - the top bar clear over the wallpaper: under it the wallpaper blurred
//   and veiled, both fading out downwards; light veil and dark text over a
//   light wallpaper, dark veil and white text otherwise (one threshold on
//   the brightness of the strip under the bar); GNOME's black bar as soon
//   as a window touches it; while workspaces slide, the black part slides
//   with the workspaces whose bar is black, following the touchpad;
// - the dock as dark glass: the wallpaper blurred behind it under the
//   bar's dark veil, always (also over a light wallpaper), a soft shadow.
// - the menus (quick settings, calendar, every popup menu) as dark glass:
//   what is under them (windows or wallpaper) blurred live, under a veil;
// - the overview and the app grid over the blurred, darkened wallpaper.
// - Straight to the desktop after login, also when the dock was enabled
//   after the start.
// - GTK 3 applications follow the accent colour and dark mode: the theme of
//   desktop/gtk3 made for them.
// - The workspace indicator (GNOME's popup when the workspace changes):
//   off by default, above the dock when on (Settings > Multitasking).
// - XeeonOS updates: an icon in the top bar while an update (system or
//   extension) is downloaded and installed, when an update is available,
//   and when an update or an extension is ready and waits for a restart
//   (files written by xctl, see docs/settings.md); clicking it opens the
//   Updates page of Settings. The notifications are not ours: they come
//   from apps/update-notifier, as from Settings.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {PopupMenu} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import * as WorkspaceSwitcherPopup from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

const STATE_DIR = '/var/lib/xeeonos';
const SYSTEM_UPDATE = 'update-available';
const EXTENSIONS_UPDATE = 'extensions-update-available';
const INSTALLED_UPDATE = 'update-installed';
// What xctl is doing, written while a unit started by Settings runs:
// an update (system or extensions), or an extension turned on or off.
const RUN_DIRS = {'xeeonos-update': 'update', 'xeeonos-extension': 'extension'};
// The extensions whose change waits for a restart (names on one line).
const EXT_RESTART = '/run/xeeonos/extensions-restart';
const BUSY_PHASES = ['check', 'prepare', 'download', 'verify', 'install'];

// The few words of the extension, in the languages of XeeonOS.
const WORDS = {
    en: {
        update: 'XeeonOS update', ready: '%s ready', extensions: 'System extensions', newer: 'Updates ready',
        restart: 'Restart to use it', restartThem: 'Restart to use them',
    },
    it: {
        update: 'Aggiornamento', ready: '%s pronto', extensions: 'Estensioni di sistema', newer: 'Aggiornamenti pronti',
        restart: 'Riavvia per usarlo', restartThem: 'Riavvia per usarle',
    },
    de: {
        update: 'XeeonOS-Update', ready: '%s bereit', extensions: 'Systemerweiterungen', newer: 'Updates bereit',
        restart: 'Neu starten, um es zu verwenden', restartThem: 'Neu starten, um sie zu verwenden',
    },
    fr: {
        update: 'Mise à jour de XeeonOS', ready: '%s prête', extensions: 'Extensions système', newer: 'Mises à jour prêtes',
        restart: 'Redémarrer pour l\'utiliser', restartThem: 'Redémarrer pour les utiliser',
    },
    es: {
        update: 'Actualización de XeeonOS', ready: '%s lista', extensions: 'Extensiones de sistema', newer: 'Actualizaciones listas',
        restart: 'Reinicia para usarla', restartThem: 'Reinicia para usarlas',
    },
    // pt_BR (GLib also gives "pt").
    pt: {
        update: 'Atualização do XeeonOS', ready: '%s pronta', extensions: 'Extensões de sistema', newer: 'Atualizações prontas',
        restart: 'Reinicie para usá-la', restartThem: 'Reinicie para usá-las',
    },
};

function words() {
    for (const name of GLib.get_language_names()) {
        const lang = name.split(/[_.@]/)[0];
        if (WORDS[lang])
            return WORDS[lang];
    }
    return WORDS.en;
}

// The name people read, the same rule as xctl's version::display:
// 27.1-2T3 -> "27.1 (testing build)", 27.1.1-1S25 -> "27.1.1", 27.1-2S9 ->
// "27.1", 27.1-2D7 -> "27.1 (development build)"; a major, YY.0, reads YY
// (27.0-1S25 -> "27", its fixes keep the 0: 27.0.1); a name without a code
// stays as it is.
function displayVersion(version) {
    const m = /^(\d+\.\d+)(\.\d+)?-\d+([A-Z])\d+$/.exec(version ?? '');
    if (!m)
        return version;
    const [, number, fix, letter] = m;
    const base = !fix && number.endsWith('.0') ? number.slice(0, -2) : number;
    if (!fix && letter === 'T')
        return `${base} (testing build)`;
    if (letter === 'S')
        return `${base}${fix ?? ''}`;
    if (letter === 'D')
        return `${base}${fix ?? ''} (development build)`;
    return version;
}

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? new TextDecoder().decode(bytes).trim() : null;
    } catch {
        return null;
    }
}

// --- Straight to the desktop after login ------------------------------------

// GNOME opens the overview at login. XeeonOS Dock (Dash to Dock) skips it,
// but only when it is enabled while the shell starts; GNOME loads
// extensions asynchronously, and when the dock comes after the start the
// overview stays open (seen in CI on #94). So once the start is over,
// XeeonOS Shell closes it itself: it waits for any animation, and gives up
// after ten seconds. With the dock turned off it leaves GNOME's overview
// open, as GNOME does: there the dash is the way to open apps.
const DOCK_UUID = 'xeeonos-dock@xeeonos.github.io';

function dockEnabled() {
    // How GNOME Shell decides which extensions run.
    const s = global.settings;
    return !s.get_boolean('disable-user-extensions') &&
        s.get_strv('enabled-extensions').includes(DOCK_UUID) &&
        !s.get_strv('disabled-extensions').includes(DOCK_UUID);
}

class LoginOverview {
    constructor() {
        this._timer = 0;
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', () => this._close(), this);
        else
            this._close();
    }

    _close() {
        if (!dockEnabled()) {
            console.log('XeeonOS Shell: login overview left open (dock off)');
            return;
        }
        let waited = 0;
        let last = '';
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            waited += 250;
            const o = Main.overview;
            // For the journal: how the overview is, each time it changes.
            const state = `visible ${o.visible}, shown ${o._shown}, ` +
                `animating ${o.animationInProgress}, state ${o._shownState}`;
            if (state !== last)
                console.log(`XeeonOS Shell: overview ${state} (${waited} ms)`);
            last = state;
            if (o.visible && waited < 10000) {
                if (!o.animationInProgress) {
                    // Visible but no longer "shown": an earlier hide()
                    // was swallowed, and every hide() after it is
                    // ignored. show() sets the flag again without
                    // animating, so hide() works.
                    if (!o._shown)
                        o.show();
                    o.hide();
                }
                return GLib.SOURCE_CONTINUE;
            }
            this._timer = 0;
            console.log(`XeeonOS Shell: login overview done (overview visible: ${o.visible})`);
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        Main.layoutManager.disconnectObject(this);
        if (this._timer)
            GLib.source_remove(this._timer);
    }
}

// --- Once per frame ---------------------------------------------------------

// Runs `callback` once, just before the next frame is drawn, however many
// times it is asked meanwhile: dragging a window or sliding the dock
// changes things on every frame, and checking them more often than the
// screen is drawn is wasted (the lag Ivan saw on 26.12 testing).
class OncePerFrame {
    constructor(callback) {
        this._callback = callback;
        this._id = 0;
    }

    queue() {
        if (this._id)
            return;
        this._id = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._id = 0;
            this._callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    cancel() {
        if (this._id)
            global.compositor.get_laters().remove(this._id);
        this._id = 0;
    }
}

// Runs `callback` once, when the main loop is idle, however many times it
// is asked meanwhile.
class IdleOnce {
    constructor(callback) {
        this._callback = callback;
        this._id = 0;
    }

    queue() {
        if (this._id)
            return;
        this._id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._id = 0;
            this._callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    cancel() {
        if (this._id)
            GLib.source_remove(this._id);
        this._id = 0;
    }
}

// --- The wallpaper, small ----------------------------------------------------

// A 64-pixel-wide copy of the wallpaper of the current scheme, made once per
// wallpaper and kept in the user's cache: the top bar reads its brightness,
// the dock stretches it behind itself (stretched that much, it looks like a
// strong blur, and nothing is blurred again while the desktop is in use).
const SMALL_WIDTH = 64;

class SmallWallpaper {
    constructor(cacheDir, onChanged) {
        this._cacheDir = cacheDir;
        this._onChanged = onChanged;
        this.path = null;        // the small PNG
        this.dark = false;       // the dark style (also the window glass's colours)
        this.pixbuf = null;
        this.width = this.height = 0; // size of the real wallpaper
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._background.connectObject('changed', () => this._reload(), this);
        this._interface.connectObject('changed::color-scheme', () => this._reload(), this);
        this._reload();
    }

    _source() {
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        let uri = this._background.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        if (!uri)
            uri = this._background.get_string('picture-uri');
        try {
            return Gio.File.new_for_uri(uri).get_path();
        } catch {
            return null;
        }
    }

    _reload() {
        this.path = null;
        this.pixbuf = null;
        this.dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        const source = this._source();
        if (source && GLib.file_test(source, GLib.FileTest.EXISTS)) {
            try {
                const info = Gio.File.new_for_path(source).query_info('time::modified', 0, null);
                const stamp = info.get_attribute_uint64('time::modified');
                const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
                    `${source}:${stamp}:${SMALL_WIDTH}`, -1).slice(0, 16);
                const path = GLib.build_filenamev([this._cacheDir, `wallpaper-${name}.png`]);
                const [, width, height] = GdkPixbuf.Pixbuf.get_file_info(source);
                if (!GLib.file_test(path, GLib.FileTest.EXISTS)) {
                    const small = GdkPixbuf.Pixbuf.new_from_file_at_scale(source, SMALL_WIDTH, -1, true);
                    GLib.mkdir_with_parents(this._cacheDir, 0o700);
                    small.savev(path, 'png', [], []);
                }
                this.pixbuf = GdkPixbuf.Pixbuf.new_from_file(path);
                this.path = path;
                this.width = width;
                this.height = height;
            } catch (e) {
                console.warn(`XeeonOS Shell: no small wallpaper: ${e.message}`);
            }
        }
        this._onChanged();
    }

    // Where the wallpaper lies on a monitor ("zoom": it covers the
    // monitor): its top-left corner and the size of one small pixel, in
    // stage pixels. Null without a wallpaper.
    placement(monitor) {
        if (!this.pixbuf || !monitor || !this.width)
            return null;
        const zoom = Math.max(monitor.width / this.width, monitor.height / this.height);
        return {
            left: monitor.x + (monitor.width - this.width * zoom) / 2,
            top: monitor.y + (monitor.height - this.height * zoom) / 2,
            pixel: this.width * zoom / this.pixbuf.get_width(),
        };
    }

    // Mean linear luminance (0-1, WCAG's) of the wallpaper under a rectangle
    // of the screen (stage pixels), read from the small copy: stretched
    // that much it is the blurred wallpaper the bar and the dock show.
    luminance(monitor, x, y, w, h) {
        const at = this.placement(monitor);
        if (!at)
            return 0;
        // The same rectangle of the same wallpaper: the same answer.
        const key = `${this.path} ${monitor.x},${monitor.y},${monitor.width},${monitor.height} ${x},${y},${w},${h}`;
        if (key === this._luminanceKey)
            return this._luminance;
        const p = this.pixbuf;
        const pw = p.get_width(), ph = p.get_height();
        const clamp = (v, max) => Math.min(max - 1, Math.max(0, v));
        const x0 = clamp(Math.floor((x - at.left) / at.pixel), pw);
        const x1 = clamp(Math.ceil((x + w - at.left) / at.pixel) - 1, pw);
        const y0 = clamp(Math.floor((y - at.top) / at.pixel), ph);
        const y1 = clamp(Math.ceil((y + h - at.top) / at.pixel) - 1, ph);
        const pixels = p.get_pixels();
        const stride = p.get_rowstride();
        const n = p.get_n_channels();
        const lin = c => {
            c /= 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        let sum = 0, count = 0;
        for (let py = y0; py <= y1; py++) {
            for (let px = x0; px <= x1; px++) {
                const i = py * stride + px * n;
                sum += 0.2126 * lin(pixels[i]) + 0.7152 * lin(pixels[i + 1]) +
                    0.0722 * lin(pixels[i + 2]);
                count++;
            }
        }
        this._luminanceKey = key;
        this._luminance = count ? sum / count : 0;
        return this._luminance;
    }

    // Paints the stretched small wallpaper, as it lies on `monitor`, into a
    // Cairo context whose origin is at stage position (ax, ay).
    paint(cr, monitor, ax, ay) {
        const at = this.placement(monitor);
        if (!at || !this.path)
            return false;
        if (this.path !== this._surfacePath) {
            try {
                this._surface = Cairo.ImageSurface.createFromPNG(this.path);
                this._surfacePath = this.path;
            } catch {
                this._surface = null;
                this._surfacePath = null;
            }
        }
        if (!this._surface)
            return false;
        cr.save();
        cr.translate(at.left - ax, at.top - ay);
        cr.scale(at.pixel, at.pixel);
        cr.setSourceSurface(this._surface, 0, 0);
        const pattern = cr.getSource();
        pattern.setFilter(Cairo.Filter.BILINEAR);
        pattern.setExtend(Cairo.Extend.PAD);
        cr.paint();
        cr.restore();
        return true;
    }

    destroy() {
        this._background.disconnectObject(this);
        this._interface.disconnectObject(this);
    }
}

// --- Top bar: clear over the wallpaper, black under a window -------------

// One rule for the bar, whatever the light/dark mode: the mean
// linear luminance of the (blurred) wallpaper under the bar. Above LIGHT:
// light veil and dark text and icons; below: dark veil and white.
const LIGHT = 0.5;
// The linear luminance of a Cogl.Color (0-255 channels), as the rule above.
function luminance(color) {
    const lin = v => {
        v /= 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(color.red) + 0.7152 * lin(color.green) + 0.0722 * lin(color.blue);
}
// The settings of XeeonOS Desktop Icons (desktop/desktop-icons).
const ICONS_SCHEMA = 'org.gnome.shell.extensions.xeeonos-desktop-icons';
// The veils, as [r, g, b, alpha at their strongest].
const VEIL_LIGHT = [250 / 255, 250 / 255, 250 / 255, 0.62];
const VEIL_DARK = [0, 0, 0, 0.50];

// Under the clear bar, in the background layer (above the wallpaper, below
// every window): the wallpaper blurred and veiled, both fading out over
// twice the bar's height. The blur is the small wallpaper stretched, whole
// up to 60% of the bar and then fading as (1 - t)^1.3; the veil fades as
// (1 - y / height)^1.8 (the "E3" mockups).
const BAR_FADE = 2;

const BarVeil = GObject.registerClass(
class BarVeil extends St.DrawingArea {
    // In the background layer, or (`parent`) on top of one of the pictures
    // of a workspace that GNOME slides while switching workspaces.
    constructor(wallpaper, parent = null) {
        super({name: 'xeeonosBarVeil', reactive: false, visible: false});
        this._wallpaper = wallpaper;
        this._light = false;
        this._main = !parent;
        (parent ?? Main.layoutManager._backgroundGroup).add_child(this);
    }

    // Placed over the top of `monitor`, light or dark veil, at (x, y) in
    // its parent (the monitor's origin in the background layer).
    place(monitor, light, x = monitor.x, y = monitor.y) {
        // Above the wallpaper, also when GNOME made a new background actor
        // (it puts them at the bottom, but stay sure).
        const group = this.get_parent();
        if (this._main && group.get_last_child() !== this)
            group.set_child_above_sibling(this, null);
        const height = Math.round(Main.panel.height * BAR_FADE);
        this.set_position(x, y);
        this.set_size(monitor.width, height);
        this._monitor = monitor;
        this._light = light;
        this.show();
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [width] = this.get_surface_size();
        const W = this.width, H = this.height;
        if (W <= 0 || H <= 0 || !this._monitor) {
            cr.$dispose();
            return;
        }
        cr.scale(width / W, width / W);
        const bar = Main.panel.height;
        const steps = 12;
        // The blurred wallpaper, through a mask that fades it out.
        cr.pushGroup();
        // The wallpaper as it lies on the monitor, from the monitor's top
        // left corner: also while a workspace slides, the blur slides with
        // the wallpaper under it.
        const painted = this._wallpaper.paint(cr, this._monitor,
            this._monitor.x, this._monitor.y);
        cr.popGroupToSource();
        if (painted) {
            const mask = new Cairo.LinearGradient(0, 0, 0, H);
            const sharp = Math.min(0.99, 0.6 * bar / H);
            mask.addColorStopRGBA(0, 0, 0, 0, 1);
            for (let i = 0; i <= steps; i++) {
                const t = i / steps;
                mask.addColorStopRGBA(sharp + (1 - sharp) * t, 0, 0, 0, (1 - t) ** 1.3);
            }
            cr.mask(mask);
        }
        // The veil.
        const [r, g, b, alpha] = this._light ? VEIL_LIGHT : VEIL_DARK;
        const veil = new Cairo.LinearGradient(0, 0, 0, H);
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            veil.addColorStopRGBA(t, r, g, b, alpha * (1 - t) ** 1.8);
        }
        cr.setSource(veil);
        cr.paint();
        cr.$dispose();
        if (!this._painted && this._main) {
            this._painted = true;
            console.log(`XeeonOS Shell: bar veil painted ${W}x${H}`);
        }
    }
});

// While workspaces slide, the bar's solid part slides with the workspaces
// whose bar is solid (a window touches it): a strip of the solid bar's
// colour on top of the picture of each such workspace, in the pictures
// GNOME slides (so it follows the touchpad 1:1 and comes back with a
// cancelled gesture), and the bar itself clear. Over a strip, the bar's
// text and icons take the solid bar's colours: this shader turns the grey
// pixels of the bar (text, symbolic icons) to the opposite grey inside the
// `spans` (two, from x to x, in the bar's pixels; empty when x1 <= x0) or
// the `box` (left, right, top, 1 when used: the overview, below),
// when the clear bar's text would not show on the strip (dark text over a
// dark strip, or light over light). Coloured pixels (app icons) stay.
const INK_DECLARATIONS = `
uniform float width;
uniform vec4 spans;
uniform vec4 box;
uniform float height;
`;
const INK_CODE = `
float x = cogl_tex_coord_in[0].x * width;
float inside = max(clamp(min(x - spans.x, spans.y - x) + 0.5, 0.0, 1.0),
                   clamp(min(x - spans.z, spans.w - x) + 0.5, 0.0, 1.0));
float y = cogl_tex_coord_in[0].y * height;
inside = max(inside, clamp(min(min(x - box.x, box.y - x), y - box.z) + 0.5, 0.0, 1.0) * box.w);
float a = cogl_color_out.a;
if (inside > 0.0 && a > 0.0) {
    vec3 c = cogl_color_out.rgb / a;
    float grey = 1.0 - smoothstep(0.08, 0.2, max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)));
    vec3 ink = vec3(1.0) - c;
    cogl_color_out.rgb = mix(c, ink, inside * grey) * a;
}
`;

const BarInk = GObject.registerClass(
class BarInk extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, INK_DECLARATIONS, INK_CODE);
    }

    // `spans`: up to two [x0, x1] in the bar's pixels.
    place(width, spans) {
        const flat = [-1, -1, -1, -1];
        spans.slice(0, 2).forEach(([x0, x1], i) => {
            // From the bar's own edge: no soft edge on its first pixel.
            flat[2 * i] = x0 <= 0 ? -1 : x0;
            flat[2 * i + 1] = x1;
        });
        this.set_uniform_float('width', 1, [width]);
        this.set_uniform_float('spans', 4, flat);
        this.set_uniform_float('box', 4, [0, 0, 0, 0]);
        this.queue_repaint();
    }

    // Below `top` between `left` and `right` (the workspace's picture as the
    // overview opens or closes).
    placeBox(width, height, left, right, top) {
        this.set_uniform_float('width', 1, [width]);
        this.set_uniform_float('height', 1, [height]);
        this.set_uniform_float('spans', 4, [-1, -1, -1, -1]);
        // From the bar's own edges: no soft edge on its first pixels.
        this.set_uniform_float('box', 4, [
            left <= 0 ? -1 : left,
            right >= width ? width + 1 : right,
            top <= 0 ? -1 : top,
            1]);
        this.queue_repaint();
    }
});

// Over the wallpaper the bar is clear, over the veil above, its text and
// icons dark or white, with a soft shadow like the dock's (stylesheet.css:
// classes xeeonos-clear + xeeonos-on-light or xeeonos-on-dark). As soon as
// a window touches it (a maximized window, or one moved under it) and in
// the overview, it is GNOME's own bar again, and the veil goes.
//
// While workspaces slide (switching workspace), GNOME shows above every
// window a picture of each workspace with its own copy of the wallpaper,
// which hid the veil for the whole slide: each picture whose workspace has
// a clear bar gets a veil of its own, which slides with it.
//
// While the overview opens or closes the bar stays where it is, as in GNOME.
// Solid (a maximized window), it fades: that is GNOME's own change of style
// ("showing", "hiding"; 250 ms, or as long as the gesture takes to settle).
// Clear, the wallpaper behind it belongs to the picture of the workspace that
// shrinks: GNOME's picture is only the work area, so the bar's part of the
// wallpaper vanished in one frame and came back in one. Here the picture
// starts as the whole screen, bar included, and its top edge comes down to
// GNOME's on the way (_lift*), 1:1 with the gesture. The bar's text is the
// overview's white, dark over the picture of a light wallpaper (BarInk).
class TopBar {
    constructor(wallpaper) {
        this._wallpaper = wallpaper;
        this._state = '';
        this.light = null;
        // Until the bar was solid once: GNOME's dark bar.
        this._solidColor = new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 255});
        this._veil = new BarVeil(wallpaper);
        this._windows = new Set();
        // Windows shown at least once. A new window is known (window-created)
        // before it has its first picture and its place: Settings, opened on
        // a ThinkPad, sat at the top of the screen for ~0.4 s before it was
        // shown, and the bar went black for that time (26.12 testing.444).
        this._shown = new Set();
        // Windows moving or resizing: one check per frame, not per signal.
        this._frame = new OncePerFrame(() => this.update());
        global.display.connectObject(
            'window-created', (_d, w) => this._watch(w, false),
            'restacked', () => this._frame.queue(),
            this);
        global.window_manager.connectObject('switch-workspace', () => {
            if (Main.overview.visible)
                this._liftBegin();
            this._frame.queue();
        }, this);
        this._lift = null;
        Main.overview.connectObject(
            'showing', () => {
                this._liftBegin();
                this.update();
            },
            'hiding', () => {
                this._liftBegin();
                this.update();
            },
            'hidden', () => {
                this._liftEnd();
                this.update();
            },
            this);
        Main.layoutManager.connectObject('monitors-changed', () => this.update(true), this);
        Main.panel.connectObject('notify::height', () => this.update(true), this);
        for (const actor of global.get_window_actors())
            this._watch(actor.meta_window, true);
        // A workspace switch: GNOME's pictures of the workspaces, one group
        // per monitor, added to the top layer while they slide.
        this._switch = null;
        Main.uiGroup.connectObject('child-added', (_g, actor) => {
            if (actor instanceof WorkspaceAnimation.MonitorGroup)
                this._switchBegin(actor);
        }, this);
        this._injections = new InjectionManager();
        const bar = this;
        this._injections.overrideMethod(WorkspaceAnimation.WorkspaceBackground.prototype,
            '_createBackground', create => function (...args) {
                const result = create.call(this, ...args);
                try {
                    bar._veilSwitch(this, this._workspace, this._monitor);
                } catch (e) {
                    console.warn(`XeeonOS Shell: veil while switching: ${e.message}`);
                }
                return result;
            });
        this.update();
    }

    // A veil on the picture of `workspace` that GNOME slides, if the bar
    // is clear on that workspace (positions inside the picture are from the
    // monitor's top left corner).
    _veilSwitch(picture, workspace, monitor) {
        const primary = Main.layoutManager.primaryMonitor;
        if (!workspace || !primary || monitor?.index !== primary.index ||
            this.light === null || this._covered(workspace))
            return;
        const veil = new BarVeil(this._wallpaper, picture);
        veil.place(primary, this.light, 0, 0);
        if (!this._switchLogged) {
            this._switchLogged = true;
            console.log('XeeonOS Shell: bar veil while switching workspace');
        }
    }

    // The workspaces start to slide (a gesture, or a keyboard switch that
    // GNOME animates): a strip of the solid bar on the picture of each
    // workspace whose bar is solid, the bar clear while they slide. Not
    // over a workspace with a full-screen window (it covers the bar).
    _switchBegin(group) {
        const primary = Main.layoutManager.primaryMonitor;
        if (this._switch || !primary || group.index !== primary.index || Main.overview.visible)
            return;
        // Read again: the light or dark style may have changed since.
        if (this._state === 'solid')
            this._solidColor = Main.panel.get_theme_node().get_background_color();
        const strips = [];
        for (const picture of group._workspaceGroups ?? []) {
            const ws = picture.workspace;
            if (!ws || !this._covered(ws) ||
                ws.list_windows().some(w => w.get_monitor() === primary.index && w.is_fullscreen()))
                continue;
            const strip = new Clutter.Actor({
                name: 'xeeonosBarStrip',
                reactive: false,
                background_color: this._solidColor,
            });
            strip.set_position(0, 0);
            strip.set_size(primary.width, Main.panel.height);
            picture.add_child(strip);
            strips.push({picture, strip});
        }
        this._switch = {group, strips, ink: null};
        this._cancelUnswitch();
        // The bar changes at once, also when the switch ends: no fade.
        Main.panel.add_style_class_name('xeeonos-switching');
        group.connectObject(
            'notify::progress', () => this._switchMoved(),
            'destroy', () => this._switchEnd(),
            this);
        this.update(true);
        this._switchMoved();
        if (!this._switchLoggedBar) {
            this._switchLoggedBar = true;
            console.log(`XeeonOS Shell: bar strips while switching workspace: ${strips.length}`);
        }
    }

    // Where the strips are now, for the bar's text over them. The dark gap
    // that GNOME leaves between two pictures counts as a dark strip.
    _switchMoved() {
        const sw = this._switch;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!sw || !monitor)
            return;
        const width = monitor.width;
        const from = sw.group._container.x;
        const solidDark = luminance(this._solidColor) < LIGHT;
        let spans = [];
        if (this.light && solidDark) {
            // Dark text: everything but the pictures with a clear bar.
            const solid = new Set(sw.strips.map(({picture}) => picture));
            const clear = sw.group._workspaceGroups
                .filter(picture => !solid.has(picture))
                .map(picture => from + picture.x)
                .filter(x => x < width && x + width > 0)
                .sort((a, b) => a - b);
            let x = 0;
            for (const at of clear) {
                if (at > x)
                    spans.push([x, at]);
                x = at + width;
            }
            if (x < width)
                spans.push([x, width + 1]);
        } else if (!this.light && !solidDark) {
            // Light text over a light solid bar.
            spans = sw.strips.map(({picture}) => from + picture.x)
                .filter(x => x < width && x + width > 0)
                .map(x => [x, x + width]);
        }
        if (spans.length && !sw.ink) {
            sw.ink = new BarInk();
            Main.panel.add_effect(sw.ink);
        }
        sw.ink?.place(Main.panel.width, spans);
    }

    // The pictures are gone (GNOME destroys them at the end): the bar as
    // the workspace now shown wants it, in the same frame.
    _switchEnd() {
        const sw = this._switch;
        if (!sw)
            return;
        this._switch = null;
        sw.group.disconnectObject(this);
        if (sw.ink)
            Main.panel.remove_effect(sw.ink);
        for (const {strip} of sw.strips)
            strip.destroy();
        this.update(true);
        this._unswitch();
    }

    // The bar's own fades again, a moment after a change made without them.
    _unswitch() {
        this._cancelUnswitch();
        // Without the fade only once the new look is in place (St may
        // compute the style later, and then both changes together faded).
        this._unswitchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._unswitchId = 0;
            Main.panel.remove_style_class_name('xeeonos-switching');
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelUnswitch() {
        if (this._unswitchId)
            GLib.source_remove(this._unswitchId);
        this._unswitchId = 0;
    }

    // While the overview is there: GNOME's picture of the active workspace
    // (again when another one becomes active).
    _liftBegin() {
        const monitor = Main.layoutManager.primaryMonitor;
        const views = Main.overview._overview?.controls?._workspacesDisplay?._workspacesViews;
        const picture = views?.[monitor?.index]?.getActiveWorkspace?.()?._background;
        if (this._lift?.picture === picture)
            return;
        this._liftEnd();
        if (!picture?._bin || !picture._bgManager || this.light === null)
            return;
        // The veil on the picture, under the pictures of the windows. In a
        // holder without a size: GNOME gives the workspace the proportions
        // its children ask for, and the veil itself (as wide as the monitor)
        // kept it as wide as the monitor while it got lower: the wallpaper
        // looked stretched, and the veil lay across the middle of the
        // screen (26.12 testing.492).
        const holder = new Clutter.Actor({
            name: 'xeeonosBarLift',
            reactive: false,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
        });
        holder.set_size(0, 0);
        const veil = new Clutter.Clone({source: this._veil});
        // Cut like the picture's round corners.
        const mask = new WindowMask();
        veil.add_effect(mask);
        holder.add_child(veil);
        picture._bin.add_child(holder);
        const lift = {picture, holder, veil, mask, ink: null};
        this._lift = lift;
        // GNOME may destroy the picture (and this with it) before the end.
        holder.connect('destroy', () => {
            lift.holder = null;
            if (this._lift === lift)
                this._liftEnd();
        });
        picture.connectObject('notify::allocation', () => this._liftPlace(), holder);
        // The text's colours last, when all of the overview is in its place.
        global.stage.connectObject('before-paint', () => this._liftInk(), holder);
        this._liftPlace();
        if (!this._liftLogged) {
            this._liftLogged = true;
            console.log(`XeeonOS Shell: bar ${this._covered() ? 'fades' : 'clear'} with the overview`);
        }
    }

    // GNOME has placed the picture for this frame: how much of the bar's part
    // of the wallpaper it shows (all of it on the desktop, nothing in the
    // overview or when a window touches the bar), and the veil on it.
    _liftPlace() {
        const {picture, holder, veil, mask} = this._lift;
        const monitor = Main.layoutManager.primaryMonitor;
        const area = monitor && Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const width = picture.allocation.x2 - picture.allocation.x1;
        const zoom = area ? width / area.width : 0;
        if (!(zoom > 0)) // not laid out yet
            return;
        const value = Main.overview._overview.controls._stateAdjustment.value;
        const left = this._covered() ? 0 : 1 - Math.clamp(value, 0, 1);
        const strip = (area.y - monitor.y) * left;
        this._liftCrop(picture, area, monitor, strip, zoom);
        holder.opacity = Math.round(255 * left);
        veil.set_scale(zoom, zoom);
        veil.translation_x = (monitor.x - area.x) * zoom;
        veil.translation_y = (monitor.y - area.y) * zoom;

        mask.shape(monitor.width, this._veil.height,
            [area.x - monitor.x, area.y - monitor.y - strip],
            [area.width, area.height + strip],
            picture._bgManager.backgroundActor.content.rounded_clip_radius);
        this._lift.top = left > 0 ? -strip * zoom : null;
    }

    _liftInk() {
        const lift = this._lift;
        const monitor = Main.layoutManager.primaryMonitor;
        const wanted = this.light && monitor && (lift.top ?? null) !== null;
        if (wanted && !lift.ink) {
            lift.ink = new BarInk();
            Main.panel.add_effect(lift.ink);
        } else if (!wanted && lift.ink) {
            Main.panel.remove_effect(lift.ink);
            lift.ink = null;
            lift.box = null;
        }
        if (!wanted)
            return;
        const [x, y] = lift.picture.get_transformed_position();
        const left = x - monitor.x;
        const box = [left, left + lift.picture.width, y - monitor.y + lift.top];
        if (lift.box?.every((n, i) => n === box[i])) // nothing moved: no new frame
            return;
        lift.box = box;
        lift.ink.placeBox(Main.panel.width, Main.panel.height, ...box);
    }

    // `strip` pixels of the wallpaper above the work area. Two things cut
    // GNOME's picture: the wallpaper's own rounded rectangle, in the
    // monitor's pixels, and the actor around it.
    _liftCrop(picture, area, monitor, strip, zoom) {
        const rect = new Graphene.Rect();
        rect.init(area.x - monitor.x, area.y - monitor.y - strip,
            area.width, area.height + strip);
        picture._bgManager.backgroundActor.content.set_rounded_clip_bounds(rect);
        picture._bin.clip_to_allocation = strip <= 0;
        if (strip > 0)
            picture._bin.set_clip(0, -strip * zoom, area.width * zoom, (area.height + strip) * zoom);
        else
            picture._bin.remove_clip();
    }

    _liftEnd() {
        const lift = this._lift;
        if (!lift)
            return;
        this._lift = null;
        if (lift.ink)
            Main.panel.remove_effect(lift.ink);
        if (lift.holder) { // else the picture is gone too
            const monitor = Main.layoutManager.primaryMonitor;
            if (monitor && lift.picture._bgManager) {
                const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
                this._liftCrop(lift.picture, area, monitor, 0, 1);
            }
            lift.holder.destroy();
        }
        if (!this._state.startsWith('on '))
            this._veil.hide();
    }

    // `shown`: a window that was there before us counts as shown.
    _watch(win, shown) {
        if (this._windows.has(win))
            return;
        this._windows.add(win);
        if (shown)
            this._shown.add(win);
        win.connectObject(
            'shown', () => {
                this._shown.add(win);
                this._frame.queue();
            },
            'position-changed', () => this._frame.queue(),
            'size-changed', () => this._frame.queue(),
            'notify::minimized', () => this._frame.queue(),
            'unmanaged', () => {
                win.disconnectObject(this);
                this._windows.delete(win);
                this._shown.delete(win);
                this._frame.queue();
            },
            this);
    }

    // True when a window of `workspace` touches the bar. On the active
    // workspace only windows already shown count (a window still waiting
    // for its first picture is not on the screen); the windows of another
    // workspace (the one GNOME slides in) are counted as they are.
    _covered(workspace = global.workspace_manager.get_active_workspace()) {
        const active = workspace === global.workspace_manager.get_active_workspace();
        const panel = Main.panel;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return false;
        const [, panelY] = panel.get_transformed_position();
        const bottom = panelY + panel.height;
        return workspace.list_windows().some(w =>
            (!active || this._shown.has(w)) &&
            w.showing_on_its_workspace() &&
            !w.minimized &&
            w.get_monitor() === monitor.index &&
            w.get_window_type() !== Meta.WindowType.DESKTOP &&
            w.get_frame_rect().y <= bottom);
    }

    // XeeonOS Desktop Icons: the labels of the icons are dark on a light
    // wallpaper and white on a dark one, with the rule of the bar but on the
    // whole wallpaper (the icons sit everywhere on it).
    _labels(monitor) {
        // Only when the wallpaper or the monitor changed: update() runs on
        // every restack, and a whole-monitor average (which also pushes the
        // bar's out of the wallpaper's one-entry cache) on every frame made
        // the shell crawl under software rendering.
        const key = `${this._wallpaper.path} ${monitor.x},${monitor.y},${monitor.width},${monitor.height}`;
        if (key === this._labelsKey)
            return;
        this._labelsKey = key;
        const lum = this._wallpaper.luminance(monitor, monitor.x, monitor.y,
            monitor.width, monitor.height);
        const dark = lum > LIGHT;
        if (dark === this._darkLabels)
            return;
        this._darkLabels = dark;
        const source = Gio.SettingsSchemaSource.get_default();
        if (!source.lookup(ICONS_SCHEMA, true))
            return;
        const settings = new Gio.Settings({schema_id: ICONS_SCHEMA});
        if (settings.get_boolean('dark-text-in-labels') !== dark)
            settings.set_boolean('dark-text-in-labels', dark);
        console.log(`XeeonOS Shell: icon labels ${dark ? 'dark' : 'light'} (luminance ${lum.toFixed(3)})`);
    }

    // `again`: the wallpaper, the monitors or the bar changed, draw again.
    update(again = false) {
        const monitor = Main.layoutManager.primaryMonitor;
        let light = false;
        let lum = 0;
        if (monitor) {
            lum = this._wallpaper.luminance(monitor, monitor.x, monitor.y,
                monitor.width, Math.max(1, Main.panel.height));
            light = lum > LIGHT;
        }
        if (monitor)
            this._labels(monitor);
        if (light !== this.light) {
            this.light = light;
            console.log(`XeeonOS Shell: look ${light ? 'light' : 'dark'} (luminance ${lum.toFixed(3)})`);
            again = true;
        }
        let state = 'solid';
        if (Main.overview.visibleTarget)
            state = 'overview';
        else if (monitor && (this._switch || !this._covered()))
            // Until the overview is gone its dark back is behind the bar.
            state = light && !Main.overview.visible ? 'on light' : 'on dark';
        if (state === this._state && !again)
            return;
        const changed = state !== this._state;
        this._state = state;
        if (state.startsWith('on ') && monitor)
            this._veil.place(monitor, light);
        else if (!this._lift) // its copy on the picture needs it
            this._veil.hide();
        if (!changed)
            return;
        console.log(`XeeonOS Shell: top bar ${state === 'on light' || state === 'on dark' ? `clear (${state})` : state}`);
        const panel = Main.panel;
        const clear = state.startsWith('on ');
        for (const [name, on] of [
            ['xeeonos-clear', clear],
            ['xeeonos-on-light', state === 'on light'],
            ['xeeonos-on-dark', state === 'on dark'],
        ]) {
            if (on)
                panel.add_style_class_name(name);
            else
                panel.remove_style_class_name(name);
        }
        // GNOME's solid bar colour (light or dark with the style), for the
        // strips that slide while switching workspace.
        if (state === 'solid')
            this._solidColor = panel.get_theme_node().get_background_color();
    }

    destroy() {
        this._liftEnd();
        this._switchEnd();
        this._cancelUnswitch();
        Main.panel.remove_style_class_name('xeeonos-switching');
        Main.uiGroup.disconnectObject(this);
        this._injections.clear();
        this._frame.cancel();
        for (const win of this._windows)
            win.disconnectObject(this);
        this._windows.clear();
        this._shown.clear();
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.panel.disconnectObject(this);
        this._veil.destroy();
        for (const name of ['xeeonos-clear', 'xeeonos-on-light', 'xeeonos-on-dark'])
            Main.panel.remove_style_class_name(name);
    }
}

// --- Dock: dark glass with a shadow -----------------------------------------

// Behind XeeonOS Dock (a Dash to Dock), a glass of our own: a soft shadow
// and, inside the dock's rounded corners, the small wallpaper stretched
// (blurred) under the bar's dark veil. Always dark, whatever the wallpaper:
// GNOME's white app icons (Settings, Software) stay readable, and it is the
// same in the overview. It lives in the shell's top layer just below
// the dock and follows the dock's background, so nothing of it is clipped by
// the dock (the shadow drawn by the dock itself was cut at its edges). The
// dock's own background is transparent (stylesheet.css).
//
// The shadow is GNOME's own window shadow (libadwaita window.csd), drawn
// by DOCK_CODE below:
//   box-shadow: 0 0 14px 5px rgba(0,0,0,.15), 0 0 5px 2px rgba(0,0,0,.10),
//               0 0 0 1px rgba(0,0,0,.05);
const SHADOW = 27;             // room around the dock: 5 + 1.5 * 14, rounded up

// A rounded rectangle as a Cairo path.
function roundedPath(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

// GLSL shared by the glass shaders (dock and menus): the signed distance
// from a rounded rectangle (negative inside), and the share of a Gaussian
// shadow layer that covers a point `d` pixels out of the shape (CSS blur =
// 2 sigma; P(X > z) for a standard normal X, Abramowitz-Stegun 7.1.26 erf).
const GLASS_GLSL = `
float xeeonos_box(vec2 p, vec2 origin, vec2 box, float radius) {
    vec2 half_box = box * 0.5;
    vec2 q = abs(p - origin - half_box) - (half_box - vec2(radius));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
float xeeonos_tail(float z) {
    float x = abs(z) / 1.4142135;
    float t = 1.0 / (1.0 + 0.3275911 * x);
    float erf = 1.0 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t -
        0.284496736) * t + 0.254829592) * t * exp(-x * x);
    return z >= 0.0 ? (1.0 - erf) / 2.0 : (1.0 + erf) / 2.0;
}
float xeeonos_shadow(float d, float blur, float spread, float alpha) {
    float sigma = blur * 0.5;
    float x = d - spread;
    float cover = sigma > 0.0 ? xeeonos_tail(x / sigma) : (x < 0.0 ? 1.0 : 0.0);
    return alpha * cover;
}
`;

// The dock's glass, drawn by the GPU: the small wallpaper stretched (the
// texture of `wall`, a child), and this shader for the rounded shape, the
// veil, the faint light edge and GNOME's window shadow around it. `size`,
// `margin` (the room for the shadow), `radius` and `scale` in the actor's
// own pixels; the texture's coordinates span the whole actor.
const DOCK_DECLARATIONS = `
uniform vec2 size;
uniform float margin;
uniform float radius;
uniform float veil;
uniform float scale;
${GLASS_GLSL}
`;
const DOCK_CODE = `
vec2 p = cogl_tex_coord_in[0].xy * size;
float sdf = xeeonos_box(p, vec2(margin), size - vec2(2.0 * margin), radius);
float inside = clamp(0.5 - sdf, 0.0, 1.0);
float edge = clamp(1.0 - abs(sdf + 0.5 * scale) / scale, 0.0, 1.0);
float d = max(sdf, 0.0);
float clear = (1.0 - xeeonos_shadow(d, 14.0 * scale, 5.0 * scale, 0.15)) *
    (1.0 - xeeonos_shadow(d, 5.0 * scale, 2.0 * scale, 0.10)) *
    (1.0 - xeeonos_shadow(d, 0.0, 1.0 * scale, 0.05));
float shadow = (1.0 - clear) * (1.0 - inside);
float o = cogl_color_out.a;
cogl_color_out = vec4((cogl_color_out.rgb * (1.0 - veil) + vec3(0.06 * edge) * o) * inside,
    (inside + shadow) * o);
`;

const DockMask = GObject.registerClass(
class DockMask extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DOCK_DECLARATIONS, DOCK_CODE);
    }

    shape(width, height, margin, radius, scale) {
        this.set_uniform_float('size', 2, [width, height]);
        this.set_uniform_float('margin', 1, [margin]);
        this.set_uniform_float('radius', 1, [radius]);
        this.set_uniform_float('veil', 1, [VEIL_DARK[3]]);
        this.set_uniform_float('scale', 1, [scale]);
    }
});

// The glass behind one dock. It follows the dock in the same frame: it is
// moved and sized (and allocated at once) as soon as the dock or one of
// the actors that carry it gets a new place, size or slide, never a frame
// later; and as everything is drawn by the GPU, a new size costs nothing
// (26.12 testing: drawn by the CPU a frame after the dock, its glass ended
// in a straight cut while the dock grew or shrank).
// How long the dock glass follows every frame after the dock last moved
// (longer than the dock's slide and zoom animations).
const AWAKE_MS = 1000;
// --- Glass that costs little -----------------------------------------------

// Blurring is what makes the desktop slow on integrated GPUs, and GNOME does
// it again for everything on the screen in every frame in which something
// moves: once for each window with a glass sidebar, once more for each
// picture of that window (workspace switch, overview, the copy under the
// dock and the menus). On a ThinkPad T495 switching workspace stuttered
// (27.0 testing.43). So what does not have to be live is kept as a picture.

// Keeps the last picture of its actor, drawn again only when `interval`
// milliseconds have passed since the last time, or after
// refresh(). Clutter's own offscreen effect does the drawing; it would
// draw again whenever anything inside the actor changed.
//
// The picture can be cut to a box with round corners and made more
// colourful (cut()) as it is put on the screen, at the screen's own size
// however small the picture is: no second picture for that.
const STILL_DECLARATIONS = `
uniform vec2 start;
uniform vec2 span;
uniform vec4 box;
uniform float radius;
uniform float saturation;
${GLASS_GLSL}
`;
const STILL_CODE = `
if (box.z > 0.0) {
    vec2 p = start + cogl_tex_coord_in[0].xy * span;
    float inside = clamp(0.5 - xeeonos_box(p, box.xy, box.zw, radius), 0.0, 1.0);
    float grey = dot(cogl_color_out.rgb, vec3(0.299, 0.587, 0.114));
    cogl_color_out.rgb = clamp(mix(vec3(grey), cogl_color_out.rgb, saturation),
        0.0, cogl_color_out.a);
    cogl_color_out *= inside;
}
`;

const StillPicture = GObject.registerClass(
class StillPicture extends Clutter.ShaderEffect {
    constructor(interval) {
        super();
        this.interval = interval;
        this._stale = true;
        this._drawn = 0;
        // Whole. Said, not left out: the uniforms of all these effects
        // share one GPU program, and one never set has the last one's value
        // (the calendar's glass came out cut like a window's).
        this.cut(1, 1, 1, [0, 0, 0, 0], 0, 1);
        this._laterId = 0;
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, STILL_DECLARATIONS, STILL_CODE);
    }

    // The actor is `width` x `height`, shown `zoom` times larger; `box`
    // [x, y, width, height] and `radius` in the larger pixels.
    cut(width, height, zoom, box, radius, saturation) {
        const [startX, spanX] = offscreenSpan(width);
        const [startY, spanY] = offscreenSpan(height);
        this.set_uniform_float('start', 2, [startX * zoom, startY * zoom]);
        this.set_uniform_float('span', 2, [spanX * zoom, spanY * zoom]);
        this.set_uniform_float('box', 4, box);
        this.set_uniform_float('radius', 1, [radius]);
        this.set_uniform_float('saturation', 1, [saturation]);
    }

    refresh() {
        this._stale = true;
        this.actor?.queue_redraw();
    }

    vfunc_paint(node, context, flags) {
        const DIRTY = Clutter.EffectPaintFlags.ACTOR_DIRTY;
        if (flags & DIRTY || this._stale) {
            const now = GLib.get_monotonic_time() / 1000;
            const wait = this._stale ? 0 : this._drawn + this.interval - now;
            if (wait <= 0) {
                this._stale = false;
                this._drawn = now;
                flags |= DIRTY;
            } else {
                flags &= ~DIRTY;
                // What changed now is drawn when its time comes.
                if (!this._laterId) {
                    this._laterId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait), () => {
                        this._laterId = 0;
                        this.refresh();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }
        }
        super.vfunc_paint(node, context, flags);
    }

    // Also when the actor is destroyed.
    vfunc_set_actor(actor) {
        if (!actor && this._laterId) {
            GLib.source_remove(this._laterId);
            this._laterId = 0;
        }
        super.vfunc_set_actor(actor);
    }
});

// True when a window (not the desktop icons) of the active workspace is
// under the rectangle, in stage coordinates.
function windowUnder(x, y, w, h) {
    const workspace = global.workspace_manager.get_active_workspace();
    return workspace.list_windows().some(win => {
        if (!win.showing_on_its_workspace() || win.minimized ||
            win.get_window_type() === Meta.WindowType.DESKTOP)
            return false;
        const r = win.get_frame_rect();
        return r.x < x + w && r.x + r.width > x && r.y < y + h && r.y + r.height > y;
    });
}

// How often the live blur behind the dock and the menus is made again while
// something moves under it, and the radius it is made with: what is under
// the glass is drawn smaller first (about 8 times for the dock, 4 for the
// menus), blurred with this radius and enlarged. It looks the same, for a
// fraction of the pixels.
const BACKDROP_MS = 50;
// Once a frame, however often it is shown in that frame.
const EVERY_FRAME_MS = 5;
const BACKDROP_RADIUS = 8;

// GNOME blurs only behind sidebars that are straight on the screen: a
// picture of windows turned by this many degrees (less than a pixel from
// one end of a window to the other) shows what is behind them (15%, under
// the veil) as it is, and costs no blur. (No other switch: the strength is
// one for all windows, and with none GNOME still copies what is behind
// every sidebar.)
const TILT = 0.02;

// A blur made from a small copy: what is added to `copy` is drawn `shrink`
// times smaller, blurred with BACKDROP_RADIUS and enlarged. `radius`: how
// strong the blur looks.
const SmallBlur = GObject.registerClass(
class SmallBlur extends Clutter.Actor {
    constructor(radius) {
        super({reactive: false});
        this.radius = radius;
        this._shrink = radius / BACKDROP_RADIUS;
        this.still = new StillPicture(BACKDROP_MS);
        this.add_effect(this.still);
        this.set_scale(this._shrink, this._shrink);
        this._blur = new Clutter.Actor({reactive: false, clip_to_allocation: true});
        this._blur.add_effect(new Shell.BlurEffect({
            mode: Shell.BlurMode.ACTOR, radius: BACKDROP_RADIUS, brightness: 1,
        }));
        this.add_child(this._blur);
        this.copy = new Clutter.Actor({reactive: false});
        this.copy.set_scale(1 / this._shrink, 1 / this._shrink);
        this._blur.add_child(this.copy);
    }

    // The part of `copy` to show: `w` x `h` pixels from `x`, `y`; its corner
    // is at `px`, `py` in our parent. The blur reaches `radius` beyond it,
    // so that its edges blur what is around it and not the clear outside.
    show_part(x, y, w, h, px, py) {
        const b = this.radius, k = this._shrink;
        const W = Math.ceil((w + 2 * b) / k), H = Math.ceil((h + 2 * b) / k);
        this.set_position(px - b, py - b);
        if (this.width !== W || this.height !== H) {
            this.set_size(W, H);
            this._blur.set_size(W, H);
            this.still.refresh();
        }
        this.copy.set_position(-(x - b) / k, -(y - b) / k);
    }

    // Only this box of the part, with round corners.
    cut(x, y, w, h, radius, saturation) {
        this.still.cut(this.width, this.height, this._shrink,
            [x + this.radius, y + this.radius, w, h], radius, saturation);
    }
});

// The live blur of what is under a rectangle of the screen (dock, menus).
// Only the wallpaper is copied when no window is there, so that windows
// elsewhere cost nothing; the pictures that slide, while workspaces switch.
const Backdrop = GObject.registerClass(
class Backdrop extends SmallBlur {
    constructor(radius) {
        super(radius);
        this.copy.rotation_angle_z = TILT;
        this._kind = '';
        this._area = null;
        this._frame = new OncePerFrame(() => this._choose());
        this._icons = [];
        global.display.connectObject(
            'restacked', () => this._frame.queue(),
            'window-created', (_d, win) => this._watch(win),
            this);
        for (const actor of global.get_window_actors())
            this._watch(actor.meta_window);
        global.window_manager.connectObject(
            'switch-workspace', () => this._frame.queue(), this);
        Main.uiGroup.connectObject('child-added', (_g, actor) => {
            if (actor instanceof WorkspaceAnimation.MonitorGroup) {
                actor.connectObject('destroy', () => this._choose(actor), this);
                this._choose();
            }
        }, this);
        this.connect('destroy', () => this._gone());
    }

    _watch(win) {
        win.connectObject(
            'shown', () => this._frame.queue(),
            'position-changed', () => this._frame.queue(),
            'size-changed', () => this._frame.queue(),
            'notify::minimized', () => this._frame.queue(),
            'workspace-changed', () => this._frame.queue(),
            'unmanaged', () => {
                win.disconnectObject(this);
                this._frame.queue();
            },
            this);
    }

    _gone() {
        this._frame.cancel();
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        for (const actor of global.get_window_actors())
            actor.meta_window?.disconnectObject(this);
        for (const actor of Main.uiGroup.get_children()) {
            if (actor instanceof WorkspaceAnimation.MonitorGroup)
                actor.disconnectObject(this);
        }
        Main.uiGroup.disconnectObject(this);
        this._dropIcons();
    }

    // `x`, `y`, `w`, `h`: the rectangle on the stage; `px`, `py`: its corner
    // in our parent.
    place(x, y, w, h, px, py) {
        this.show_part(x, y, w, h, px, py);
        const key = `${x} ${y} ${w} ${h}`;
        if (key === this._area?.key)
            return;
        this._area = {key, x, y, w, h};
        this._choose();
    }

    // What to copy: see above. `ending`: a switch that is just over.
    _choose(ending = null) {
        if (!this._area)
            return;
        const {x, y, w, h} = this._area;
        const sliding = Main.uiGroup.get_children().filter(a =>
            a instanceof WorkspaceAnimation.MonitorGroup && a !== ending);
        const kind = sliding.length ? 'slide'
            : windowUnder(x - this.radius, y - this.radius,
                w + 2 * this.radius, h + 2 * this.radius) ? 'windows' : 'wallpaper';
        // Everything moves in every frame of a switch.
        this.still.interval = kind === 'slide' ? EVERY_FRAME_MS : BACKDROP_MS;
        if (kind === this._kind && kind !== 'slide')
            return;
        this._kind = kind;
        this._dropIcons();
        this.copy.destroy_all_children();
        if (kind === 'slide') {
            for (const group of sliding) {
                const m = Main.layoutManager.monitors[group.index];
                if (m)
                    this._add(group, m.x, m.y, m.width, m.height);
            }
        } else if (kind === 'windows') {
            // global.window_group has no size of its own (its children
            // paint where they are): as big as the stage.
            this._add(global.window_group, 0, 0, global.stage.width, global.stage.height);
        } else {
            this._add(Main.layoutManager._backgroundGroup, 0, 0,
                global.stage.width, global.stage.height);
            for (const actor of global.get_window_actors()) {
                if (actor.meta_window?.get_window_type() !== Meta.WindowType.DESKTOP)
                    continue;
                const clone = this._add(actor, actor.x, actor.y, actor.width, actor.height);
                actor.connectObject('destroy', () => {
                    clone.destroy();
                    this._icons = this._icons.filter(a => a !== actor);
                }, this);
                this._icons.push(actor);
            }
        }
        this.still.refresh();
    }

    _add(source, x, y, width, height) {
        const clone = new Clutter.Clone({source, x, y, width, height});
        this.copy.add_child(clone);
        return clone;
    }

    _dropIcons() {
        for (const actor of this._icons)
            actor.disconnectObject(this);
        this._icons = [];
    }
});

// The live blur behind the dock (27): what is under it, windows or
// wallpaper, as the menus do (a copy of the windows' layer, blurred by
// GNOME's Shell.BlurEffect), as soft as the window sidebars (SidebarBlur).
// The stretched wallpaper stays under it: it shows in the overview (whose
// windows are not in that layer) and if the live blur cannot be made.
const DOCK_BLUR = 60;

const DockGlass = GObject.registerClass(
class DockGlass extends Clutter.Actor {
    constructor(wallpaper, container) {
        super({name: 'xeeonosDockGlass', reactive: false, clip_to_allocation: true});
        this._wallpaper = wallpaper;
        this._container = container;
        this._background = container.dash._background;
        this._mask = new DockMask();
        this.add_effect(this._mask);
        this._wall = new St.Widget({reactive: false});
        this.add_child(this._wall);
        this._blur = new Backdrop(DOCK_BLUR);
        this.add_child(this._blur);
        Main.uiGroup.insert_child_below(this, container);
        // Clears the dock's own background (stylesheet.css): the class
        // makes our rule beat Dash to Dock's built-in theme.
        container.add_style_class_name('xeeonos-glass');
        this._shape = '';
        this._wallKey = '';
        this._outOfStep = 0;
        this._movedSincePaint = false;
        // Every actor between the dock's background and the shell's top
        // layer: the dock moves by moving them (intellihide slides it).
        this._chain = [];
        this._watch();
        this._background.connectObject('destroy', () => this.destroy(), this);
        // While the dock moves, and for a second after: placed again right
        // before every frame is drawn, after the shell has laid it out (a
        // dock turned back on behind a window slid out of the screen in a
        // layout that told the glass nothing, and the glass was drawn where
        // the dock had been for one frame, #115 CI), and checked after it
        // (journal lines for CI, the first few only). Not while nothing
        // moves: work on every frame of the whole screen (a video, a
        // terminal, scrolling) made the desktop slow on integrated GPUs.
        this._awake = false;
        this._sleepId = 0;
        for (const [object, signals] of [
            [container, ['showing', 'hiding']],
            [global.display, ['restacked', 'window-created']],
            [global.window_manager, ['switch-workspace']],
            [Main.overview, ['showing', 'hiding', 'hidden']],
            [Main.layoutManager, ['monitors-changed']],
        ]) {
            for (const signal of signals) {
                try {
                    object.connectObject(signal, () => this._wake(), this);
                } catch (e) {
                    console.warn(`XeeonOS Shell: dock glass: no signal ${signal}: ${e.message}`);
                }
            }
        }
        this._wake();
        this._sync();
        console.log('XeeonOS Shell: dock glass on');
    }

    // Follows every actor that carries the dock. The chain is built again
    // when one of them gets a new parent: a dock turned back on is put
    // together after its glass, and a glass that watched the old chain
    // stayed 84 px above the dock while it slid in (#115 CI).
    _watch() {
        for (const a of this._chain)
            a.disconnectObject(this);
        this._chain = [];
        for (let a = this._background; a && a !== Main.uiGroup; a = a.get_parent()) {
            this._chain.push(a);
            a.connectObject(
                'notify::allocation', () => this._moved(),
                'notify::translation-x', () => this._moved(),
                'notify::translation-y', () => this._moved(),
                // Zoom animations (the dock grew from 64 to 80 pixels
                // under a glass still 64 high for two frames in CI, #110).
                'notify::scale-x', () => this._moved(),
                'notify::scale-y', () => this._moved(),
                'notify::mapped', () => this._moved(),
                'notify::opacity', () => this._moved(),
                'parent-set', () => {
                    this._watch();
                    this._moved();
                },
                this);
        }
    }

    // Something that carries the dock moved: in place now, and on every
    // frame for a second.
    _moved() {
        this._movedSincePaint = true;
        this._sync();
        this._wake();
    }

    // Follow every frame (before-paint and after-paint of the stage) until
    // nothing has moved for AWAKE_MS.
    _wake() {
        if (!this._awake) {
            this._awake = true;
            global.stage.connectObject(
                'before-paint', () => {
                    this._sync();
                    this._movedSincePaint = false;
                },
                'after-paint', () => this._check(),
                this);
        }
        if (this._sleepId)
            GLib.source_remove(this._sleepId);
        this._sleepId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AWAKE_MS, () => {
            this._sleepId = 0;
            this._awake = false;
            global.stage.disconnectObject(this);
            return GLib.SOURCE_REMOVE;
        });
    }

    // One journal line each time the glass changes state (CI reads them):
    // `kind` is the state without the position, so a dock that only moves
    // (sliding in and out) writes nothing.
    _state(state, kind = state) {
        if (kind === this._lastState)
            return;
        this._lastState = kind;
        console.log(`XeeonOS Shell: dock glass ${state}`);
    }

    _margin() {
        return SHADOW * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _sync() {
        const bg = this._background;
        if (!bg.mapped || !bg.get_stage()) {
            this.hide();
            this._state('hidden (dock not mapped)');
            return;
        }
        const f = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [x, y, w, h] = this._dockPlace();
        // Not allocated yet.
        if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
            this.hide();
            this._state('hidden (dock not allocated)');
            return;
        }
        // Already there: several signals of one layout, or a frame in which
        // the dock did not move.
        const placed = `${x} ${y} ${w} ${h} ${f} ${this._container.opacity} ${Main.overview.visible}`;
        if (this.visible && placed === this._placed &&
            this._placedOn === Main.layoutManager.monitors &&
            this.get_next_sibling() === this._container)
            return;
        this._placed = '';
        // Intellihide slides the dock out of the screen: hide the glass too,
        // or its shadow peeks out at the screen edge.
        const monitor = Main.layoutManager.findMonitorForActor(bg);
        if (monitor && (y >= monitor.y + monitor.height - 1 ||
                        y + h <= monitor.y + 1 ||
                        x >= monitor.x + monitor.width - 1 ||
                        x + w <= monitor.x + 1)) {
            this.hide();
            this._state('hidden (dock off screen)');
            return;
        }
        // Always right under the dock, never over it.
        if (this.get_parent() === Main.uiGroup &&
            this._container.get_parent() === Main.uiGroup &&
            this.get_next_sibling() !== this._container)
            Main.uiGroup.set_child_below_sibling(this, this._container);
        const m = SHADOW * f;
        const gx = x - m, gy = y - m, gw = w + 2 * m, gh = h + 2 * m;
        const r = bg.get_theme_node().get_border_radius(St.Corner.TOPLEFT) || 24 * f;
        const shape = `${gw}x${gh} ${r} ${f}`;
        if (shape !== this._shape) {
            this._shape = shape;
            this._mask.shape(gw, gh, m, r, f);
        }
        this._placeWall(monitor, gx, gy);
        this._placeBlur(gx, gy, gw, gh);
        if (this.x !== gx || this.y !== gy)
            this.set_position(gx, gy);
        if (this.width !== gw || this.height !== gh)
            this.set_size(gw, gh);
        // Now, not at the next layout: this may run while the shell lays
        // out this very frame, after the glass had its place in it.
        const box = this.get_allocation_box();
        if (box.x1 !== gx || box.y1 !== gy || box.x2 !== gx + gw || box.y2 !== gy + gh)
            this.allocate(Clutter.ActorBox.new(gx, gy, gx + gw, gy + gh));
        this.opacity = this._container.opacity;
        this.show();
        this._placed = placed;
        this._placedOn = Main.layoutManager.monitors;
        const below = this.get_next_sibling() === this._container;
        const kind = `shown ${Math.round(w)}x${Math.round(h)} opacity ${this.opacity}${below ? '' : ' NOT under the dock'}`;
        this._state(`shown ${Math.round(w)}x${Math.round(h)}+${Math.round(x)}+${Math.round(y)}` +
            ` opacity ${this.opacity}${below ? '' : ' NOT under the dock'}`, kind);
    }

    // The live blur (Backdrop). Not in the overview: the windows are
    // elsewhere then, and the wallpaper under it shows.
    _placeBlur(gx, gy, gw, gh) {
        const on = !Main.overview.visible;
        if (this._blur.visible !== on) {
            this._blur.visible = on;
            console.log(`XeeonOS Shell: dock live blur ${on ? 'on' : 'off (overview)'}`);
        }
        if (!on)
            return;
        this._blur.place(gx, gy, gw, gh, 0, 0);
    }

    // The stretched wallpaper as it lies on the monitor, seen through the
    // glass: a picture of the whole monitor, moved under the glass.
    _placeWall(monitor, gx, gy) {
        monitor ??= Main.layoutManager.primaryMonitor;
        const at = this._wallpaper.placement(monitor);
        const path = this._wallpaper.path;
        if (!at || !path) {
            if (this._wallKey !== 'none') {
                this._wallKey = 'none';
                // No wallpaper: GNOME's own dock colour under the veil.
                this._wall.set_style('background-color: #303030;');
                this._wall.set_position(0, 0);
                this._wall.set_size(monitor?.width ?? 0, monitor?.height ?? 0);
            }
            this._wall.set_position(monitor ? monitor.x - gx : 0, monitor ? monitor.y - gy : 0);
            return;
        }
        const ww = at.pixel * this._wallpaper.pixbuf.get_width();
        const wh = at.pixel * this._wallpaper.pixbuf.get_height();
        const key = `${path} ${ww}x${wh}`;
        if (key !== this._wallKey) {
            this._wallKey = key;
            const file = Gio.File.new_for_path(path).get_uri();
            this._wall.set_style(`background-image: url("${file}"); background-size: cover;`);
            this._wall.set_size(ww, wh);
        }
        this._wall.set_position(at.left - gx, at.top - gy);
    }

    // Where the dock is drawn: [x, y, width, height] on the stage. The size
    // is the one the dock was laid out with (`allocation`), not
    // get_transformed_size(): while a dock waits for a new layout (made
    // again for a new screen scale, it asks for one while being laid out)
    // that gives the size its background would like, 64 px and not the 80
    // of the dock, and the glass was drawn so for one frame (#132 CI).
    _dockPlace() {
        const [x, y] = this._background.get_transformed_position();
        const box = this._background.allocation;
        let w = box.x2 - box.x1, h = box.y2 - box.y1;
        for (const a of this._chain) {
            w *= a.scale_x;
            h *= a.scale_y;
        }
        return [x, y, w, h];
    }

    // After a frame: was the glass where the dock was?
    _check() {
        if (!this.visible || !this._background.mapped || this._outOfStep >= 5)
            return;
        // Moved after this frame was drawn, by who heard of the frame before
        // us: a dock just turned on puts itself together right then, and
        // slides out behind a window. That is the next frame's place; the
        // glass gets there before that one is drawn, and is checked then.
        if (this._movedSincePaint)
            return;
        const m = this._margin();
        const [x, y, w, h] = this._dockPlace();
        const box = this.allocation;
        const [gx, gy] = [box.x1 + m, box.y1 + m];
        const [gw, gh] = [box.x2 - box.x1 - 2 * m, box.y2 - box.y1 - 2 * m];
        const off = Math.max(Math.abs(gx - x), Math.abs(gy - y),
            Math.abs(gw - w), Math.abs(gh - h));
        if (off > 0.5) {
            this._outOfStep++;
            console.log(`XeeonOS Shell: dock glass out of step by ${off.toFixed(1)} px` +
                ` (dock ${Math.round(w)}x${Math.round(h)}+${Math.round(x)}+${Math.round(y)},` +
                ` glass ${Math.round(gw)}x${Math.round(gh)}+${Math.round(gx)}+${Math.round(gy)},` +
                ` last state: ${this._lastState})`);
            // Back in place for the next frame whatever was missed.
            this._sync();
        }
    }

    wallpaperChanged() {
        this._wallKey = '';
        this._placed = '';
        this._sync();
    }

    destroy() {
        // Called twice when the dock goes: by its background's 'destroy'
        // and by DockGlasses for its container (the second call touched a
        // disposed glass, desktop stress test 26.12-1T21).
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._sleepId)
            GLib.source_remove(this._sleepId);
        this._sleepId = 0;
        global.stage.disconnectObject(this);
        for (const [object] of [[this._container], [global.display], [global.window_manager],
            [Main.overview], [Main.layoutManager]])
            object.disconnectObject(this);
        for (const a of this._chain)
            a.disconnectObject(this);
        this._chain = [];
        this._background.disconnectObject(this);
        this._container.remove_style_class_name('xeeonos-glass');
        super.destroy();
    }
});

// Finds XeeonOS Dock (also when it comes after us or is rebuilt) and keeps
// one glass behind each.
class DockGlasses {
    constructor(wallpaper) {
        this._wallpaper = wallpaper;
        this._glasses = new Map(); // container -> DockGlass
        this._gone = new WeakSet(); // docks being destroyed
        Main.uiGroup.connectObject(
            'child-added', () => this._find(),
            'child-removed', () => this._find(),
            this);
        this._find();
    }

    _find() {
        // Adding a glass adds a child to uiGroup, which calls us again: the
        // glass must be known before it is created (26.12 PR #96 stacked
        // ~200 glasses over the dock and hid its icons).
        if (this._finding)
            return;
        this._finding = true;
        try {
            this._findDocks();
        } finally {
            this._finding = false;
        }
        if (this._glasses.size !== this._logged) {
            this._logged = this._glasses.size;
            console.log(`XeeonOS Shell: dock glasses ${this._glasses.size}`);
        }
    }

    _findDocks() {
        for (const actor of Main.uiGroup.get_children()) {
            if (actor.name !== 'dashtodockContainer' || this._glasses.has(actor) ||
                this._gone.has(actor))
                continue;
            if (!actor.dash?._background)
                continue;
            this._glasses.set(actor, null);
            const glass = new DockGlass(this._wallpaper, actor);
            this._glasses.set(actor, glass);
            actor.connectObject('destroy', () => {
                // Still in the top layer while it goes: finding it again
                // left a hidden glass behind for good, one more for each
                // new screen scale.
                this._gone.add(actor);
                this._glasses.get(actor)?.destroy();
                this._glasses.delete(actor);
            }, this);
        }
    }

    wallpaperChanged() {
        for (const glass of this._glasses.values())
            glass?.wallpaperChanged();
    }

    destroy() {
        Main.uiGroup.disconnectObject(this);
        for (const [actor, glass] of this._glasses) {
            actor.disconnectObject(this);
            glass?.destroy();
        }
        this._glasses.clear();
    }
}

// --- Menus: dark glass, blurred live -------------------------------------

// Every popup menu of the shell (quick settings, calendar, the bar's and the
// dock's menus, the desktop's right-click menu) gets, behind its content,
// what is under it (windows or wallpaper) blurred live under a dark veil,
// clipped to its rounded corners: a copy of the windows' layer
// (Clutter.Clone of global.window_group, so the menu itself is not in it)
// placed where the menu is, blurred by GNOME's own Shell.BlurEffect, and a
// small shader of ours (GlassMask) for the veil, the rounded corners and
// the faint light edge. The copy is drawn only while the menu is open.
//
// Under it, drawn once per opening, the static glass of the earlier
// versions: the wallpaper blurred under the same veil when only the
// wallpaper is under the menu, GNOME's own colour otherwise. It is what
// shows if the live blur cannot be made, and in the first frame of a menu.
//
// The glass is drawn on the menu's BoxPointer border area (an
// St.DrawingArea that GNOME puts under the content and draws nothing on in
// its theme), clipped to the content's rounded corners: no actor of ours to
// keep in step with the menu's animations, and no picture drawn as a
// rectangle behind rounded corners. The content's own background is made
// transparent (class xeeonos-glass, stylesheet.css), and its opaque cards
// and buttons translucent; behind them we paint either the glass or
// GNOME's own colour, read from the theme before our class is added.
const MENU_VEIL = [0, 0, 0, 0.70];
// The live blur: GNOME's blur radius, in logical pixels; the copy reaches
// this far beyond the menu, so its edges blur what is around the menu and
// not the transparent outside.
const MENU_BLUR = 30;

// GNOME's menu shadow (.popup-menu-content, dark shell): box-shadow 0 2px
// 4px 0 rgba(0,0,0,.2). Drawn by the glass itself, around the very shape
// of the glass: GNOME's own, drawn by St for a box that we made clear,
// showed squarer corners than the glass on a ThinkPad at 125%.
const MENU_SHADOW = {y: 2, blur: 4, alpha: 0.2};
// Room for it around the menu, in logical pixels.
const MENU_MARGIN = 10;

// Veil, rounded corners, edge and shadow on what the live blur made
// (premultiplied colours): `size` (the whole glass), `margin` (the room
// around the menu), `radius` and `scale` in the actor's own pixels; the
// texture's coordinates span the glass.
const GLASS_DECLARATIONS = `
uniform vec2 size;
uniform float margin;
uniform float radius;
uniform float veil;
uniform float scale;
uniform vec3 shadow;
${GLASS_GLSL}
`;
const GLASS_CODE = `
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 box = size - vec2(2.0 * margin);
float sdf = xeeonos_box(p, vec2(margin), box, radius);
float inside = clamp(0.5 - sdf, 0.0, 1.0);
float edge = clamp(1.0 - abs(sdf + 0.5 * scale) / scale, 0.0, 1.0);
float under = xeeonos_box(p, vec2(margin, margin + shadow.x * scale), box, radius);
float dark = xeeonos_shadow(under, shadow.y * scale, 0.0, shadow.z) * (1.0 - inside);
float o = cogl_color_out.a;
cogl_color_out = vec4((cogl_color_out.rgb * (1.0 - veil) + vec3(0.08 * edge) * o) * inside,
    (inside + dark) * o);
`;

const GlassMask = GObject.registerClass(
class GlassMask extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            GLASS_DECLARATIONS, GLASS_CODE);
    }

    shape(width, height, margin, radius, scale) {
        this.set_uniform_float('size', 2, [width, height]);
        this.set_uniform_float('margin', 1, [margin]);
        this.set_uniform_float('radius', 1, [radius]);
        this.set_uniform_float('veil', 1, [MENU_VEIL[3]]);
        this.set_uniform_float('scale', 1, [scale]);
        this.set_uniform_float('shadow', 3, [MENU_SHADOW.y, MENU_SHADOW.blur, MENU_SHADOW.alpha]);
    }
});

class MenuGlass {
    constructor(wallpaper) {
        this._wallpaper = wallpaper;
        this._menus = new Set();
        this._cache = new Map(); // monitor index -> {key, surface}
        this._injections = new InjectionManager();
        const glass = this;
        this._injections.overrideMethod(PopupMenu.prototype, 'open', open => function (...args) {
            const result = open.call(this, ...args);
            try {
                glass._attach(this);
            } catch (e) {
                console.warn(`XeeonOS Shell: menu glass: ${e.message}`);
            }
            return result;
        });
    }

    _attach(menu) {
        const border = menu._boxPointer?._border;
        if (!border || !menu.box)
            return;
        if (!this._menus.has(menu)) {
            this._menus.add(menu);
            const node = menu.box.get_theme_node();
            menu._xeeonosSolid = node.get_background_color();
            menu._xeeonosEdge = node.get_border_color(St.Side.TOP);
            menu.box.add_style_class_name('xeeonos-glass');
            border.connectObject('repaint', () => this._paint(menu, border), this);
            menu.connectObject('destroy', () => this._forget(menu), this);
            // A menu that destroys itself (the window menu, when it closes)
            // has already destroyed its actors when it says 'destroy':
            // _forget must not touch them then.
            border.connectObject('destroy', () => {
                menu._xeeonosGone = true;
            }, this);
            try {
                this._makeLive(menu, border);
            } catch (e) {
                console.warn(`XeeonOS Shell: menu live blur: ${e.message}`);
            }
        }
        // What is under the menu is looked at once per opening, at its
        // first paint (the menu has its place only then).
        menu._xeeonosBare = null;
        border.queue_repaint();
        menu._xeeonosLive?.place.queue();
    }

    // The glass of a whole monitor, made once per wallpaper and monitor:
    // the stretched wallpaper with the veil already on it, at half size (it
    // is a strong blur, half size loses nothing). Painting a menu is then one
    // copy of a piece of it, also while a menu grows (quick settings
    // submenus), never the wallpaper and the veil again.
    _glassFor(monitor) {
        const key = `${this._wallpaper.path}|${monitor.x},${monitor.y},${monitor.width}x${monitor.height}`;
        let entry = this._cache.get(monitor.index);
        if (entry?.key === key)
            return entry.surface;
        entry?.surface?.finish();
        const surface = new Cairo.ImageSurface(Cairo.Format.RGB24,
            Math.ceil(monitor.width / 2), Math.ceil(monitor.height / 2));
        const cr = new Cairo.Context(surface);
        cr.scale(0.5, 0.5);
        const painted = this._wallpaper.paint(cr, monitor, monitor.x, monitor.y);
        cr.setSourceRGBA(...MENU_VEIL);
        cr.paint();
        cr.$dispose();
        entry = {key, surface: painted ? surface : null};
        this._cache.set(monitor.index, entry);
        console.log(`XeeonOS Shell: menu glass made for monitor ${monitor.index}` +
            ` (${monitor.width}x${monitor.height}${painted ? '' : ', no wallpaper'})`);
        return entry.surface;
    }

    // The live blur of `menu`, inside the border area (above GNOME's and
    // our drawing on it, below the menu's content). The border area (an
    // St.DrawingArea) does not allocate children: `glass` is allocated
    // here, its own children by its fixed layout. `glass` (clipped to
    // the menu, GlassMask) holds `blur` (Backdrop).
    _makeLive(menu, border) {
        const glass = new Clutter.Actor({
            name: 'xeeonosMenuGlass', reactive: false, clip_to_allocation: true,
        });
        const mask = new GlassMask();
        glass.add_effect(mask);
        const blur = new Backdrop(MENU_BLUR);
        glass.add_child(blur);
        border.add_child(glass);
        glass.hide();
        menu._xeeonosLive = {glass, mask, blur, place: new IdleOnce(() => this._placeLive(menu))};
        // Placed again whenever the menu's content gets a new place or size.
        menu.box.connectObject('notify::allocation', () => menu._xeeonosLive?.place.queue(), this);
    }

    // Where the menu is now (from the allocations, as the static glass):
    // run when idle, after the border area was drawn (moving actors while
    // drawing is not allowed; a later for the next frame would wait for a
    // frame that a still menu never asks for: the quick settings stayed
    // without glass in CI).
    _placeLive(menu) {
        const live = menu._xeeonosLive;
        const box = menu.box;
        const boxPointer = menu._boxPointer;
        if (!live || !boxPointer)
            return;
        // Its last allocation: between frames the quick settings' content
        // is often waiting for a new one (has_allocation() false), and the
        // glass never got placed.
        if (!box?.get_parent()) {
            this._notPlaced(menu, 'content not in the menu');
            return;
        }
        const [bx, by] = this._offset(box, boxPointer);
        const [ox, oy] = this._offset(boxPointer._border, boxPointer);
        const [sx, sy] = this._offset(box, global.stage);
        const [w, h] = box.allocation.get_size();
        if (w <= 0 || h <= 0) {
            this._notPlaced(menu, `content ${w}x${h}`);
            return;
        }
        const r = box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
        const f = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // The glass reaches MENU_MARGIN beyond the menu, for the shadow.
        const m = MENU_MARGIN * f;
        const x = bx - ox - m, y = by - oy - m;
        const gw = w + 2 * m, gh = h + 2 * m;
        live.glass.set_position(x, y);
        live.glass.set_size(gw, gh);
        live.mask.shape(gw, gh, m, r, f);
        live.blur.place(sx, sy, w, h, m, m);
        if (!live.glass.visible) {
            live.glass.show();
            // The static glass under it is no longer needed.
            menu._boxPointer?._border?.queue_repaint();
        }
        live.glass.allocate(Clutter.ActorBox.new(x, y, x + gw, y + gh));
        if (!menu._xeeonosLiveLogged) {
            menu._xeeonosLiveLogged = true;
            console.log(`XeeonOS Shell: menu live blur (${box.style_class})`);
        }
        // Where the menu is, once per place and size (CI finds the menu in
        // its screenshots with it, to look at the corners).
        const place = `${Math.round(sx)},${Math.round(sy)} ${Math.round(w)}x${Math.round(h)} radius ${r}`;
        if (menu._xeeonosPlace !== place) {
            menu._xeeonosPlace = place;
            console.log(`XeeonOS Shell: menu at ${place} stage ${global.stage.width}x${global.stage.height}` +
                ` (${box.style_class})`);
        }
    }

    // Once per menu and reason, for the journal.
    _notPlaced(menu, reason) {
        if (menu._xeeonosNotPlaced === reason)
            return;
        menu._xeeonosNotPlaced = reason;
        console.log(`XeeonOS Shell: menu live blur not placed yet (${menu.box?.style_class}): ${reason}`);
    }

    _forget(menu) {
        const gone = menu._xeeonosGone;
        if (!gone)
            menu.box?.disconnectObject(this);
        if (menu._xeeonosLive) {
            menu._xeeonosLive.place.cancel();
            if (!gone)
                menu._xeeonosLive.glass.destroy();
            delete menu._xeeonosLive;
        }
        if (!gone)
            menu._boxPointer?._border?.disconnectObject(this);
        menu.disconnectObject(this);
        if (!gone)
            menu.box?.remove_style_class_name('xeeonos-glass');
        delete menu._xeeonosSolid;
        delete menu._xeeonosGone;
        this._menus.delete(menu);
    }

    // Position of `actor` inside `ancestor`, from the allocations only: the
    // menu's opening animation (translation, scale) does not move the glass.
    //
    // The last allocations as they are (the `allocation` property), never
    // get_allocation_box(): that one lays the whole stage out first when
    // any actor on the way is waiting for a new allocation, and _paint runs
    // inside the border area's repaint, which St emits at once from
    // queue_repaint(). A layout there allocates the border area again,
    // whose allocation repaints it again, inside the first repaint: St
    // frees the buffer that the first repaint is drawing into, and the
    // shell crashes (26.12 testing, the calendar opened while a
    // notification banner was up: SIGSEGV in cogl_buffer_unmap under
    // st_drawing_area_queue_repaint). A menu that waits for a new place is
    // allocated soon anyway, and its border area repainted with it.
    _offset(actor, ancestor) {
        let x = 0, y = 0;
        for (let a = actor; a && a !== ancestor; a = a.get_parent()) {
            const box = a.allocation;
            x += box.x1;
            y += box.y1;
        }
        return [x, y];
    }

    // True when nothing but the wallpaper is under the rectangle.
    _bare(x, y, w, h) {
        if (Main.overview.visible || Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
            return false;
        return !windowUnder(x, y, w, h);
    }

    _paint(menu, border) {
        const cr = border.get_context();
        try {
            const box = menu.box;
            const W = border.width, H = border.height;
            const [width] = border.get_surface_size();
            if (W <= 0 || H <= 0 || !box.has_allocation())
                return;
            // GNOME's own drawing left its translation and its path (the
            // box outline, square in GNOME's theme): start over, or the
            // clip below would be their union and the glass square.
            cr.identityMatrix();
            cr.newPath();
            cr.scale(width / W, width / W);
            const boxPointer = menu._boxPointer;
            const [bx, by] = this._offset(box, boxPointer);
            const [ox, oy] = this._offset(border, boxPointer);
            const [sx, sy] = this._offset(box, global.stage);
            const [w, h] = box.allocation.get_size();
            const x = bx - ox, y = by - oy;
            const r = box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
            const monitor = Main.layoutManager.monitors.find(m =>
                sx + w / 2 >= m.x && sx + w / 2 < m.x + m.width &&
                sy + h / 2 >= m.y && sy + h / 2 < m.y + m.height) ??
                Main.layoutManager.primaryMonitor;
            // With the live blur in place, nothing under it: it covers the
            // menu whole (before 27.1 the static glass was drawn under it
            // anyway, on every repaint of the menu).
            const live = Boolean(menu._xeeonosLive?.glass.visible);
            if (menu._xeeonosBare === null && !live)
                menu._xeeonosBare = this._bare(sx, sy, w, h);
            const surface = !live && menu._xeeonosBare && monitor ? this._glassFor(monitor) : null;
            cr.save();
            roundedPath(cr, x, y, w, h, r);
            cr.clip();
            const glass = live || Boolean(surface);
            if (live) {
                // The live blur, drawn above this area, is the glass.
            } else if (glass) {
                // The border area's origin is at stage (sx - x, sy - y).
                cr.translate(monitor.x - (sx - x), monitor.y - (sy - y));
                cr.scale(2, 2);
                cr.setSourceSurface(surface, 0, 0);
                cr.getSource().setFilter(Cairo.Filter.BILINEAR);
                cr.paint();
            } else {
                const c = menu._xeeonosSolid;
                cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255);
                cr.paint();
            }
            cr.restore();
            // The 1-pixel edge, ours too: St fills the corners of a
            // transparent box with its border colour (light squares in the
            // calendar's corners in CI), so the box's border is clear
            // (stylesheet.css). Over the glass a faint light edge like the
            // dock's, over GNOME's colour GNOME's own.
            const f = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const e = menu._xeeonosEdge;
            if (glass)
                cr.setSourceRGBA(1, 1, 1, 0.08);
            else
                cr.setSourceRGBA(e.red / 255, e.green / 255, e.blue / 255, e.alpha / 255);
            cr.setLineWidth(f);
            roundedPath(cr, x + f / 2, y + f / 2, w - f, h - f, r - f / 2);
            cr.stroke();
            const state = glass ? 'glass' : 'solid';
            if (menu._xeeonosState !== state) {
                menu._xeeonosState = state;
                console.log(`XeeonOS Shell: menu ${state} (${box.style_class})`);
            }
            menu._xeeonosLive?.place.queue();
        } finally {
            cr.$dispose();
        }
    }

    wallpaperChanged() {
        this._dropCache();
        for (const menu of this._menus)
            menu._boxPointer?._border?.queue_repaint();
    }

    _dropCache() {
        for (const entry of this._cache.values())
            entry.surface?.finish();
        this._cache.clear();
    }

    destroy() {
        this._dropCache();
        this._injections.clear();
        for (const menu of [...this._menus])
            this._forget(menu);
    }
}

// --- Overview and app grid: over the blurred, darkened wallpaper -----------

// GNOME paints the overview (window picker and app grid) on a flat dark
// grey (#overviewGroup). XeeonOS shows there the wallpaper blurred under a
// dark veil: on each monitor the 64-pixel copy of the wallpaper as an St
// background picture ("cover", like the wallpaper), which the GPU stretches
// (the same blur the bar and the dock draw), and over it the veil as a
// plain colour. Nothing is drawn by the CPU, and nothing again while the
// overview is in use. The overview covers the whole screen, so nothing
// else would show through it anyway, and it has no rounded corners (St
// draws a background picture as a rectangle).
const OVERVIEW_VEIL = 'rgba(0, 0, 0, 0.75)';

class OverviewGlass {
    constructor(wallpaper) {
        this._wallpaper = wallpaper;
        this._actor = new St.Widget({name: 'xeeonosOverviewGlass', reactive: false});
        const group = Main.layoutManager.overviewGroup;
        group.insert_child_at_index(this._actor, 0);
        group.add_style_class_name('xeeonos-glass');
        Main.layoutManager.connectObject('monitors-changed', () => this._build(), this);
        this._build();
    }

    _build() {
        this._actor.destroy_all_children();
        const path = this._wallpaper.path;
        const file = path ? Gio.File.new_for_path(path).get_uri() : null;
        for (const m of Main.layoutManager.monitors) {
            const monitor = new St.Widget({
                x: m.x, y: m.y, width: m.width, height: m.height,
                clip_to_allocation: true,
                // No wallpaper: GNOME's own colour.
                style: file
                    ? `background-image: url("${file}"); background-size: cover; background-position: center;`
                    : 'background-color: #222226;',
            });
            if (file) {
                monitor.add_child(new St.Widget({
                    width: m.width, height: m.height,
                    style: `background-color: ${OVERVIEW_VEIL};`,
                }));
            }
            this._actor.add_child(monitor);
        }
        console.log(`XeeonOS Shell: overview glass on ${Main.layoutManager.monitors.length} monitors` +
            `${file ? '' : ' (no wallpaper)'}`);
    }

    wallpaperChanged() {
        this._build();
    }

    destroy() {
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.overviewGroup.remove_style_class_name('xeeonos-glass');
        this._actor.destroy();
    }
}

// --- Window sidebars: GNOME's own blur behind them -------------------------

// The glass module (desktop/glass, in every libadwaita application with
// GTK 4.24 or newer) marks a window that shows a sidebar next to its
// content; the application's xeeonos.css then makes that window's
// background clear, its content opaque and the sidebar a veil (85%) that
// asks GTK for a backdrop blur. GTK hands that to GNOME Shell (Wayland
// protocol ext-background-effect-v1, GNOME 51), which blurs, live, what is
// behind the sidebar alone: the wallpaper or other windows. Nothing is
// drawn here: only how strong GNOME's blur is (one value for every window,
// GNOME's own is 24 pixels): as soft as the dock's wallpaper, so that
// over the wallpaper it looks like the glass of XeeonOS 26.12 (27.0: a
// trace of the desktop came through the content where the Shell drew the
// glass, Ivan's Settings in the dark theme).
//
// Whether the module may do it comes from glass.conf, written here from
// the settings.
const GLASS_DIR = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'xeeonos', 'glass']);
const SIDEBAR_BLUR = [60, 1.25, 0.015]; // radius, saturation, noise
const GNOME_BLUR = [24, 1.25, 0.015];   // Mutter 51's own

// `start` and `span`: where the texture lies in the glass's pixels (see
// offscreenSpan); `origin` and `box`: the window's frame in the glass's
// pixels (also the veil of the overview's lifted window picture).
const WINDOW_DECLARATIONS = `
uniform vec2 start;
uniform vec2 span;
uniform vec2 origin;
uniform vec2 box;
uniform float radius;
${GLASS_GLSL}
`;
const WINDOW_CODE = `
vec2 p = start + cogl_tex_coord_in[0].xy * span;
float inside = clamp(0.5 - xeeonos_box(p, origin, box, radius), 0.0, 1.0);
cogl_color_out *= inside;
`;

const WindowMask = GObject.registerClass(
class WindowMask extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, WINDOW_DECLARATIONS, WINDOW_CODE);
    }

    shape(width, height, origin, box, radius) {
        const [startX, spanX] = offscreenSpan(width);
        const [startY, spanY] = offscreenSpan(height);
        this.set_uniform_float('start', 2, [startX, startY]);
        this.set_uniform_float('span', 2, [spanX, spanY]);
        this.set_uniform_float('origin', 2, origin);
        this.set_uniform_float('box', 2, box);
        this.set_uniform_float('radius', 1, [radius]);
    }
});

// Where the texture of a Clutter offscreen effect (the shader's 0..1
// coordinates) lies along one side of an actor `length` pixels long, in
// the actor's pixels: [start, span]. Mutter pads the actor's box before it
// draws it into the texture (_clutter_actor_box_enlarge_for_effects: end
// at ceil(length + 0.75), start 3 pixels before the rounded length), so the
// texture is not the actor: taken as the actor, the window's rounded
// corners came out 2 pixels up and left of the window's (26.12.6: a
// crescent of clear glass past the top-left and bottom-left corners).
function offscreenSpan(length) {
    const end = Math.ceil(length + 0.75);
    const start = end - Math.round(length) - 3;
    return [start, end - start];
}

// While GNOME moves pictures of windows around (workspaces sliding, the
// overview and the app grid opening or closing), its blur is the slow part:
// made again at full size for every sidebar of every picture in every
// frame. For that time each window carries a blur of ours, made from a
// small copy (SmallBlur) of what is behind it, and GNOME's is left out
// (STRAY). The windows themselves stay live, and the sidebars look the same.

// GNOME's blur is left out behind surfaces turned by this many degrees: an
// eighth of a pixel from one end of a window to the other (see TILT). A
// little more in the overview, or its small thumbnails still count as
// straight.
const STRAY = 0.005;
const STRAY_OVERVIEW = 0.012;
// libadwaita's window corners.
const WINDOW_RADIUS = 15;

// The blur behind one window, inside its actor and below its surfaces, so
// that every picture of the window has it. The window covers it but for
// its sidebar.
const WindowBackdrop = GObject.registerClass(
class WindowBackdrop extends Clutter.Actor {
    constructor(actor) {
        super({name: 'xeeonosWindowBackdrop', reactive: false});
        this.actor = actor;
        this.win = actor.meta_window;
        this._blur = new SmallBlur(SIDEBAR_BLUR[0]);
        this.add_child(this._blur);
        this._clones = new Map(); // what is behind -> its copy
        actor.insert_child_below(this, null);
    }

    // `behind`: [{source, x, y, scale, clip}] from the bottom up, where they
    // are seen from the window's frame, in the window's own pixels; `clip`:
    // the only part to copy, in the source's. `overview`:
    // where everything moves in every frame.
    place(behind, overview) {
        const {win} = this;
        const frame = win.get_frame_rect(), buffer = win.get_buffer_rect();
        this._blur.still.interval = overview ? EVERY_FRAME_MS : BACKDROP_MS;
        // Again each time: a window may get new surfaces.
        for (const child of surfaces(this.actor)) {
            const stray = overview ? STRAY_OVERVIEW : STRAY;
            if (child.rotation_angle_z !== stray)
                child.rotation_angle_z = stray;
        }
        const area = Main.layoutManager.getWorkAreaForMonitor(win.get_monitor());
        const f = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const radius = win.fullscreen || frame.height >= area.height ? 0 : WINDOW_RADIUS * f;
        const shape = `${frame.x - buffer.x} ${frame.y - buffer.y} ${frame.width}x${frame.height} ${radius}`;
        if (shape !== this._shape) {
            this._shape = shape;
            this.set_position(frame.x - buffer.x, frame.y - buffer.y);
            this.set_size(frame.width, frame.height);
            // One pixel inside the window: nothing beside its edge.
            this._blur.show_part(0, 0, frame.width, frame.height, 0, 0);
            this._blur.cut(1, 1, frame.width - 2, frame.height - 2,
                Math.max(0, radius - 1), SIDEBAR_BLUR[1]);
        }
        const {copy} = this._blur;
        const sources = new Set(behind.map(({source}) => source));
        for (const [source, clone] of this._clones) {
            if (!sources.has(source)) {
                clone.destroy();
                this._clones.delete(source);
            }
        }
        let below = null;
        for (const {source, x, y, scale, clip} of behind) {
            let clone = this._clones.get(source);
            if (!clone) {
                clone = new Clutter.Clone({source});
                if (source.get_parent() instanceof Meta.WindowActor)
                    clone.rotation_angle_z = TILT;
                copy.add_child(clone);
                this._clones.set(source, clone);
            }
            if (clone.get_previous_sibling() !== below)
                copy.set_child_above_sibling(clone, below);
            below = clone;
            // Moved without a new layout: this runs right before a frame.
            clone.set({translation_x: x, translation_y: y, scale_x: scale, scale_y: scale});
            if (clip)
                clone.set_clip(...clip);
        }
    }

    remove() {
        for (const child of surfaces(this.actor))
            child.rotation_angle_z = 0;
        this.destroy();
    }
});

// The surfaces of a window (all of its actor but our own).
function surfaces(actor) {
    return actor.get_children().filter(c => !(c instanceof WindowBackdrop));
}

class LightSidebars {
    constructor() {
        this._groups = new Set(); // workspaces sliding, one per monitor
        this._backdrops = new Map(); // window actor -> WindowBackdrop
        this._endId = 0;
        Main.uiGroup.connectObject('child-added', (_g, actor) => {
            if (actor instanceof WorkspaceAnimation.MonitorGroup)
                this._slide(actor);
        }, this);
        const controls = Main.overview._overview?.controls;
        this._adjustments = [controls?._stateAdjustment, controls?._workspaceAdjustment]
            .filter(a => a);
        for (const adjustment of this._adjustments) {
            adjustment.connectObject('notify::value', () => {
                if (Main.overview.visible)
                    this._overviewMoves();
            }, this);
        }
    }

    _slide(group) {
        this._groups.add(group);
        group.connectObject('destroy', () => {
            this._groups.delete(group);
            this._changed();
        }, this);
        this._changed();
        if (!this._logged) {
            this._logged = true;
            const icons = [...this._backdrops.keys()].some(isDesktop);
            console.log('XeeonOS Shell: light sidebar blur while workspaces slide, ' +
                `desktop icons ${icons ? 'BLURRED TOO' : 'left alone'}`);
        }
    }

    // Until nothing has moved for a moment.
    _overviewMoves() {
        if (this._endId)
            GLib.source_remove(this._endId);
        this._endId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            this._endId = 0;
            this._changed();
            return GLib.SOURCE_REMOVE;
        });
        if (!this._backdrops.size)
            this._changed();
    }

    _changed() {
        const sliding = this._groups.size > 0;
        // The real windows are under the sliding pictures: not drawn (clear,
        // not hidden: the pictures are copies of them). Not when a monitor
        // keeps its windows during the switch.
        global.window_group.opacity =
            sliding && this._groups.size === Main.layoutManager.monitors.length ? 0 : 255;
        const on = sliding || this._endId;
        if (on && !this._on) {
            this._on = true;
            global.stage.connectObject('before-paint', () => this._place(), this);
            this._place();
        } else if (!on && this._on) {
            this._on = false;
            global.stage.disconnectObject(this);
            for (const actor of [...this._backdrops.keys()])
                this._drop(actor);
        }
    }

    _drop(actor) {
        actor.disconnectObject(this);
        actor.meta_window?.disconnectObject(this);
        this._backdrops.get(actor)?.remove();
        this._backdrops.delete(actor);
    }

    // Each window's backdrop, and what is behind it now.
    _place() {
        const overview = this._groups.size === 0;
        // From the bottom up. Windows of the other workspaces come before
        // the desktop icons in GNOME's list, but are above them.
        const actors = global.get_window_actors();
        const shown = [...actors.filter(isDesktop), ...actors.filter(a => !isDesktop(a))]
            .map(actor => overview ? this._inOverview(actor) : this._onDesktop(actor))
            .filter(w => w);
        const kept = new Set();
        for (const [i, w] of shown.entries()) {
            // Only GTK applications have glass sidebars. Not the desktop
            // icons: a clear window as big as the screen, which would show
            // the blur on the whole desktop (27.0-1T44).
            if (!w.actor.meta_window.get_gtk_application_id() || isDesktop(w.actor))
                continue;
            kept.add(w.actor);
            const behind = [...w.wallpaper];
            for (const other of shown.slice(0, i)) {
                if (!together(w, other))
                    continue;
                for (const source of surfaces(other.actor)) {
                    behind.push({
                        source,
                        x: other.bx + source.x * other.scale,
                        y: other.by + source.y * other.scale,
                        scale: other.scale,
                    });
                }
            }
            this._backdrop(w.actor).place(behind.map(({source, x, y, scale, clip}) => ({
                source, clip,
                x: (x - w.x) / w.scale,
                y: (y - w.y) / w.scale,
                scale: scale / w.scale,
            })), overview);
        }
        for (const actor of [...this._backdrops.keys()]) {
            if (!kept.has(actor))
                this._drop(actor);
        }
    }

    _backdrop(actor) {
        let backdrop = this._backdrops.get(actor);
        if (!backdrop) {
            backdrop = new WindowBackdrop(actor);
            this._backdrops.set(actor, backdrop);
            // A closing window keeps its actor for a while, but has no
            // monitor any more: nothing may be asked about it then.
            actor.meta_window.connectObject('unmanaging', () => this._drop(actor), this);
            actor.connectObject('destroy', () => this._backdrops.delete(actor), this);
        }
        return backdrop;
    }

    // Where a window is seen: its frame (`x`, `y`, `w`, `h`) and its actor
    // (`bx`, `by`) on the stage, how much smaller, on which workspace, and
    // the wallpaper behind it.
    _onDesktop(actor) {
        const win = actor.meta_window;
        if (!win || win.get_monitor() < 0 || !win.showing_on_its_workspace())
            return null;
        const frame = win.get_frame_rect();
        return {
            actor, x: frame.x, y: frame.y, w: frame.width, h: frame.height,
            bx: actor.x, by: actor.y, scale: 1,
            workspace: win.is_on_all_workspaces() ? null : win.get_workspace(),
            wallpaper: [{source: Main.layoutManager._backgroundGroup, x: 0, y: 0, scale: 1}],
        };
    }

    _inOverview(actor) {
        const win = actor.meta_window;
        const preview = win?._delegate;
        const clone = preview?.window_container?.get_children()
            .find(c => c instanceof Clutter.Clone && c.source === actor);
        if (!clone || win.get_monitor() < 0 || !clone.get_stage())
            return null;
        const [bx, by] = clone.get_transformed_position();
        const [width] = clone.get_transformed_size();
        const scale = width / actor.width;
        if (!(scale > 0) || !Number.isFinite(bx + by))
            return null;
        const frame = win.get_frame_rect(), buffer = win.get_buffer_rect();
        const wallpaper = [];
        const glass = Main.layoutManager.overviewGroup.get_first_child();
        if (glass?.name === 'xeeonosOverviewGlass')
            wallpaper.push({source: glass, x: 0, y: 0, scale: 1});
        // The workspace's picture of the wallpaper: only the work area.
        const picture = preview._workspace?._background;
        const [pw] = picture?.get_transformed_size() ?? [0];
        const area = Main.layoutManager.getWorkAreaForMonitor(picture?._monitorIndex ?? 0);
        if (pw > 0 && area) {
            const [x, y] = picture.get_transformed_position();
            const zoom = pw / area.width;
            wallpaper.push({
                source: Main.layoutManager._backgroundGroup,
                x: x - area.x * zoom, y: y - area.y * zoom, scale: zoom,
                clip: [area.x, area.y, area.width, area.height],
            });
        }
        return {
            actor, bx, by, scale,
            x: bx + (frame.x - buffer.x) * scale, y: by + (frame.y - buffer.y) * scale,
            w: frame.width * scale, h: frame.height * scale,
            workspace: preview._workspace, wallpaper,
        };
    }

    destroy() {
        Main.uiGroup.disconnectObject(this);
        for (const adjustment of this._adjustments)
            adjustment.disconnectObject(this);
        for (const group of this._groups)
            group.disconnectObject(this);
        this._groups.clear();
        if (this._endId)
            GLib.source_remove(this._endId);
        this._endId = 0;
        this._changed();
    }
}

// The window of the desktop icons (one per monitor, on all workspaces).
function isDesktop(actor) {
    return actor.meta_window?.get_window_type() === Meta.WindowType.DESKTOP;
}

// True when one of two windows can be seen behind the other.
function together(a, b) {
    return (!a.workspace || !b.workspace || a.workspace === b.workspace) &&
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

class SidebarBlur {
    constructor() {
        this._light = new LightSidebars();
        global.compositor.set_background_blur_params(...SIDEBAR_BLUR);
        console.log(`XeeonOS Shell: window sidebars blurred by GNOME (radius ${SIDEBAR_BLUR[0]})`);
    }

    wallpaperChanged() {}

    destroy() {
        this._light.destroy();
        global.compositor.set_background_blur_params(...GNOME_BLUR);
    }
}

// What the glass module may do (glass.conf, read by every libadwaita
// application): sidebars on or off.
function writeGlassConf(sidebars) {
    const text = `[Glass]\nSidebars=${sidebars}\n`;
    try {
        GLib.mkdir_with_parents(GLASS_DIR, 0o700);
        const path = GLib.build_filenamev([GLASS_DIR, 'glass.conf']);
        if (readText(path) !== text)
            GLib.file_set_contents(path, text);
    } catch (e) {
        console.warn(`XeeonOS Shell: glass.conf not written: ${e.message}`);
    }
}

// --- Glass on and off (Settings > Appearance > Glass) ----------------------

// Each part of the glass is on while its own setting and the main one are
// on, and high contrast (Accessibility) is off: then GNOME's own opaque
// look. A part turned off is taken away whole (as when the extension is
// turned off), a part turned on is made again.
const GLASS_PARTS = ['top-bar', 'dock', 'menus', 'overview', 'sidebars'];

class Glass {
    constructor(wallpaper) {
        this._wallpaper = wallpaper;
        this._parts = {};
        this._settings = new Gio.Settings({schema_id: 'io.github.xeeonos.desktop'});
        this._a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
        this._settings.connectObject('changed', () => this._apply(), this);
        this._a11y.connectObject('changed::high-contrast', () => this._apply(), this);
        this._apply();
    }

    _make(name) {
        switch (name) {
        case 'top-bar': return new TopBar(this._wallpaper);
        case 'dock': return new DockGlasses(this._wallpaper);
        case 'menus': return new MenuGlass(this._wallpaper);
        case 'overview': return new OverviewGlass(this._wallpaper);
        case 'sidebars': return new SidebarBlur();
        }
        return null;
    }

    _apply() {
        const all = this._settings.get_boolean('glass') && !this._a11y.get_boolean('high-contrast');
        const on = [];
        for (const name of GLASS_PARTS) {
            const want = all && this._settings.get_boolean(`glass-${name}`);
            if (want && !this._parts[name])
                this._parts[name] = this._make(name);
            else if (!want && this._parts[name]) {
                this._parts[name].destroy();
                delete this._parts[name];
            }
            if (want)
                on.push(name);
        }
        writeGlassConf(Boolean(this._parts.sidebars));
        const state = on.join(' ') || 'none';
        if (state !== this._state) {
            this._state = state;
            console.log(`XeeonOS Shell: glass on: ${state}`);
        }
    }

    wallpaperChanged() {
        this._parts['top-bar']?.update(true);
        for (const name of ['dock', 'menus', 'overview', 'sidebars'])
            this._parts[name]?.wallpaperChanged();
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._a11y.disconnectObject(this);
        for (const part of Object.values(this._parts))
            part.destroy();
        this._parts = {};
        writeGlassConf(false);
    }
}

// --- XeeonOS updates -------------------------------------------------------

// The status file of xctl: key=value lines (phase, version, percent, detail).
function readStatus(path) {
    const text = readText(path);
    if (!text)
        return null;
    const status = {};
    for (const line of text.split('\n')) {
        const i = line.indexOf('=');
        if (i > 0)
            status[line.slice(0, i)] = line.slice(i + 1);
    }
    return status;
}

function runningVersion() {
    const text = readText('/usr/lib/os-release') ?? '';
    const line = text.split('\n').find(l => l.startsWith('IMAGE_VERSION='));
    return line ? line.slice('IMAGE_VERSION='.length).replace(/"/g, '') : '';
}

// Open the Updates page of Settings.
function openUpdates() {
    try {
        Gio.Subprocess.new(['gnome-control-center', 'system', 'xeeonos-updates'],
            Gio.SubprocessFlags.NONE);
    } catch (e) {
        logError(e, 'XeeonOS Shell: cannot open Settings');
    }
}

const UpdateIndicator = GObject.registerClass(
class UpdateIndicator extends PanelMenu.Button {
    constructor() {
        // No menu: a click opens the Updates page of Settings.
        super(0.0, 'XeeonOS updates', true);
        this._icon = new St.Icon({
            icon_name: 'software-update-available-symbolic',
            style_class: 'system-status-icon',
        });
        this.add_child(this._icon);
        this.visible = false;
        this._version = runningVersion();
        // The units started by Settings running now (asked to
        // systemctl while a status file says busy: a unit killed halfway
        // leaves its last phase there).
        this._running = [];
        this._monitors = [];

        this._watch(STATE_DIR, name =>
            [SYSTEM_UPDATE, EXTENSIONS_UPDATE, INSTALLED_UPDATE].includes(name));
        // The status directories appear with the first unit that writes there.
        this._runDirs = new Map();
        this._watch('/run', name => {
            if (RUN_DIRS[name] || name === 'xeeonos')
                this._watchRunDirs();
            return false;
        });
        this._watchRunDirs();
        this._sync();
    }

    _watch(path, wanted) {
        try {
            const monitor = Gio.File.new_for_path(path)
                .monitor_directory(Gio.FileMonitorFlags.NONE, null);
            monitor.connect('changed', (_m, file) => {
                if (wanted(file.get_basename()))
                    this._queueSync();
            });
            this._monitors.push(monitor);
            return true;
        } catch (e) {
            return false;
        }
    }

    // /run/xeeonos and the status directories, once they exist.
    _watchRunDirs() {
        const wanted = {xeeonos: name => name === 'extensions-restart'};
        for (const dir of Object.keys(RUN_DIRS))
            wanted[dir] = name => name === 'status';
        for (const [dir, test] of Object.entries(wanted)) {
            const path = `/run/${dir}`;
            if (this._runDirs.has(dir) || !GLib.file_test(path, GLib.FileTest.IS_DIR))
                continue;
            if (this._watch(path, test))
                this._runDirs.set(dir, true);
        }
        this._queueSync();
    }

    // Status files are rewritten twice a second: once per main loop turn.
    _queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_event(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_RELEASE || type === Clutter.EventType.TOUCH_END) {
            openUpdates();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Ask systemd which units started by Settings run now.
    _askUnits() {
        if (this._asking)
            return;
        this._asking = true;
        try {
            const proc = Gio.Subprocess.new(['systemctl', 'list-units', '--no-legend', '--plain',
                '--state=activating,active,reloading', 'xeeonos-update.service',
                'xeeonos-update-extensions.service', 'xeeonos-extension-*'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (p, result) => {
                this._asking = false;
                try {
                    const [, out] = p.communicate_utf8_finish(result);
                    this._running = out.split('\n').map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
                } catch (e) {
                    this._running = [];
                }
                this._draw();
            });
        } catch (e) {
            this._asking = false;
        }
    }

    _sync() {
        this._statuses = {};
        for (const [dir, kind] of Object.entries(RUN_DIRS))
            this._statuses[kind] = readStatus(`/run/${dir}/status`);
        const busy = Object.values(this._statuses).some(s => s && BUSY_PHASES.includes(s.phase));
        if (busy) {
            this._askUnits();
            // Until the unit ends (also killed, without a last word).
            this._pollId ??= GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this._sync();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = null;
            this._running = [];
        }
        this._draw();
    }

    // What to show: an update running, then one ready for the restart,
    // then one available. Its words are for screen readers.
    _state() {
        const w = words();
        const update = this._statuses?.update;
        const extension = this._statuses?.extension;
        const runs = name => this._running.some(u => u === name || (name.endsWith('*') &&
            u.startsWith(name.slice(0, -1))));
        const busyIcon = s => s.phase === 'install' ? 'emblem-synchronizing-symbolic' : 'folder-download-symbolic';
        if (update && BUSY_PHASES.includes(update.phase) &&
            (runs('xeeonos-update.service') || runs('xeeonos-update-extensions.service')))
            return {icon: busyIcon(update), title: w.update};
        if (extension && BUSY_PHASES.includes(extension.phase) && runs('xeeonos-extension-*'))
            return {icon: busyIcon(extension), title: w.extensions};
        // The note files: the version on the first line, its build code after.
        const installed = readText(`${STATE_DIR}/${INSTALLED_UPDATE}`)?.split('\n')[0];
        if (installed && installed !== this._version)
            return {icon: 'system-reboot-symbolic', title: `XeeonOS ${displayVersion(installed)}`, subtitle: w.restart};
        if (update?.phase === 'done' && update.version && update.version !== this._version && !update.detail)
            return {icon: 'system-reboot-symbolic', title: `XeeonOS ${displayVersion(update.version)}`, subtitle: w.restart};
        if (readText(EXT_RESTART)) {
            return {icon: 'system-reboot-symbolic', title: w.extensions, subtitle: w.restartThem};
        }
        // The system first (Settings updates its extensions with it).
        const system = readText(`${STATE_DIR}/${SYSTEM_UPDATE}`);
        if (system) {
            return {icon: 'software-update-available-symbolic', title: w.update,
                subtitle: w.ready.replace('%s', displayVersion(system.split('\n')[0]))};
        }
        if (readText(`${STATE_DIR}/${EXTENSIONS_UPDATE}`))
            return {icon: 'software-update-available-symbolic', title: w.extensions, subtitle: w.newer};
        return null;
    }

    _draw() {
        const state = this._state();
        if (state) {
            this._icon.icon_name = state.icon;
            this.accessible_name = state.subtitle ? `${state.title}: ${state.subtitle}` : state.title;
        }
        this.visible = Boolean(state);
    }

    destroy() {
        if (this._syncId)
            GLib.source_remove(this._syncId);
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._syncId = this._pollId = null;
        this._monitors.forEach(m => m.cancel());
        this._monitors = [];
        super.destroy();
    }
});

// --- The theme of GTK 3 applications --------------------------------------

// GTK 3 knows neither GNOME's accent colour nor its dark mode, only the name
// of a theme, which running applications follow at once: XeeonOS has one
// theme per accent colour, light and dark (desktop/gtk3, XeeonOS-<accent>
// and XeeonOS-<accent>-dark), and this keeps the name in step with the
// settings. A theme that is not ours, chosen by the user, stays.
class Gtk3Theme {
    constructor() {
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        for (const key of ['accent-color', 'color-scheme', 'gtk-theme'])
            this._interface.connectObject(`changed::${key}`, () => this._sync(), this);
        this._sync();
    }

    _sync() {
        const now = this._interface.get_string('gtk-theme');
        if (!now.startsWith('XeeonOS'))
            return;
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark' ? '-dark' : '';
        let name = `XeeonOS-${this._interface.get_string('accent-color')}${dark}`;
        // An accent colour newer than our themes.
        if (!GLib.file_test(`/usr/share/themes/${name}`, GLib.FileTest.IS_DIR))
            name = `XeeonOS-slate${dark}`;
        if (name === now)
            return;
        this._interface.set_string('gtk-theme', name);
        console.log(`XeeonOS Shell: GTK 3 theme ${name}`);
    }

    destroy() {
        this._interface.disconnectObject(this);
        this._interface = null;
    }
}

// --- The workspace indicator ----------------------------------------------

// GNOME shows a small popup (dots, one per workspace) at the bottom of the
// screen when the workspace changes with the keyboard, and XeeonOS Dock
// shows the same one when the mouse wheel changes it over the dock: there
// it covered the dock. Settings > Multitasking turns it on or off
// (io.github.xeeonos.desktop workspace-popup, off by default); when on, it
// is placed just above the dock of its monitor, always at the same height:
// where the dock is when shown, also while the dock is hidden.
const INDICATOR_GAP = 12; // logical pixels between the dock and the popup

// The top edge, in stage pixels, of the dock of monitor `index` where it
// rests when shown, or null (no dock there, or not at the bottom). Never
// where it is drawn now: the dock slides out and back in while the
// workspace changes (it follows the workspaces) or when it hides, and the
// popup, placed while it slides, landed lower by as much as it had slid
// (on the dock, or at GNOME's place below it once it was out).
function dockTop(index) {
    const monitor = Main.layoutManager.monitors[index];
    if (!monitor)
        return null;
    for (const actor of Main.uiGroup.get_children()) {
        if (actor.name !== 'dashtodockContainer')
            continue;
        if ((actor.monitorIndex ?? Main.layoutManager.primaryIndex) !== index)
            continue;
        // The dock's box when shown (XeeonOS Dock, docking.js), and the
        // background inside it, by allocation: neither moves with the
        // slide nor with the dash's own show animation.
        const rest = actor._staticBoxGeometry;
        const box = actor._box;
        let background = actor.dash?._background;
        if (!rest || !box || !background || rest.height <= 0)
            continue;
        let y = rest.y;
        for (; background && background !== box; background = background.get_parent())
            y += background.allocation.y1;
        if (!background)
            continue;
        if (y < monitor.y + monitor.height && y > monitor.y + monitor.height / 2)
            return y;
    }
    return null;
}

class WorkspaceIndicator {
    constructor() {
        this._settings = new Gio.Settings({schema_id: 'io.github.xeeonos.desktop'});
        this._injections = new InjectionManager();
        const settings = this._settings;
        this._injections.overrideMethod(WorkspaceSwitcherPopup.WorkspaceSwitcherPopup.prototype, 'display',
            display => function (...args) {
                if (!settings.get_boolean('workspace-popup')) {
                    // GNOME and the dock keep it in a variable that its
                    // destroy signal clears.
                    this.destroy();
                    return;
                }
                placeAboveDock(this);
                display.call(this, ...args);
            });
    }

    destroy() {
        this._injections.clear();
        this._settings = null;
    }
}

// Each monitor's popup (MonitorWorkspaceSwitcherPopup, aligned to the
// bottom of its monitor) lifted above that monitor's dock.
function placeAboveDock(popup) {
    const f = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    for (const child of popup) {
        if (!child._list)
            continue;
        const constraint = child.get_constraints().find(c => 'index' in c && 'primary' in c);
        const index = !constraint || constraint.primary ? Main.layoutManager.primaryIndex : constraint.index;
        const monitor = Main.layoutManager.monitors[index];
        const top = dockTop(index);
        if (!monitor || top === null) {
            child._list.set_style(null);
            continue;
        }
        const lift = Math.round((monitor.y + monitor.height - top) / f) + INDICATOR_GAP;
        child._list.set_style(`margin-bottom: ${lift}px;`);
    }
}

// --- The login sound -------------------------------------------------------

// Settings > Sound > Login Sound (io.github.xeeonos.desktop login-sound, off
// by default): `desktop-login` of the sound theme, once per login. GNOME has
// no such sound. The screen lock turns this extension off and on again, but
// the module stays loaded, so this variable lasts as long as the session.
let greeted = false;

class LoginSound {
    constructor() {
        this._timer = 0;
        if (greeted)
            return;
        greeted = true;
        const settings = new Gio.Settings({schema_id: 'io.github.xeeonos.desktop'});
        const sound = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        if (!settings.get_boolean('login-sound') || !sound.get_boolean('event-sounds'))
            return;
        // PipeWire starts together with the shell: wait (up to 10 s) for a
        // real output, or the sound would go nowhere.
        const mixer = Volume.getMixerControl();
        let waited = 0;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            waited += 250;
            const sink = mixer.get_default_sink();
            const ready = sink && sink.name !== 'auto_null';
            if (!ready && waited < 10000)
                return GLib.SOURCE_CONTINUE;
            this._timer = 0;
            if (ready)
                global.display.get_sound_player().play_from_theme('desktop-login', 'Login', null);
            console.log(`XeeonOS Shell: login sound ${ready ? 'played' : 'skipped, no output'} (${waited} ms)`);
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }
}

// --- The extension ---------------------------------------------------------

export default class XeeonosShell extends Extension {
    enable() {
        const cache = GLib.build_filenamev([GLib.get_user_cache_dir(), 'xeeonos-shell']);
        this._wallpaper = new SmallWallpaper(cache, () => this._glass?.wallpaperChanged());
        this._glass = new Glass(this._wallpaper);
        this._login = new LoginOverview();
        this._loginSound = new LoginSound();
        this._gtk3Theme = new Gtk3Theme();
        this._workspaceIndicator = new WorkspaceIndicator();
        this._updates = new UpdateIndicator();
        Main.panel.addToStatusArea('xeeonos-updates', this._updates, 0, 'right');
    }

    disable() {
        this._updates?.destroy();
        this._login?.destroy();
        this._loginSound?.destroy();
        this._loginSound = null;
        this._gtk3Theme?.destroy();
        this._gtk3Theme = null;
        this._workspaceIndicator?.destroy();
        this._workspaceIndicator = null;
        this._glass?.destroy();
        this._wallpaper?.destroy();
        this._updates = this._login = this._glass = this._wallpaper = null;
    }
}
