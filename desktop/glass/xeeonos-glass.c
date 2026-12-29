/* XeeonOS glass and colours: what makes GNOME applications look like
 * XeeonOS, from /usr, with nothing in the user's home (docs/desktop.md,
 * "Applications" and "Glass").
 *
 * A GIO module, loaded by every GLib program that finds it in
 * GIO_EXTRA_MODULES: native applications (environment.d) and Flatpak ones
 * (global override, from /var/lib/xeeonos/gio-modules). It does three
 * things, each only where it applies:
 *
 * - Colours, GTK 4.20 or newer: the XeeonOS colours (xeeonos.css,
 *   libadwaita's colour variables) for the whole program, at a priority
 *   above libadwaita's style and below the application's own and the
 *   user's ~/.config/gtk-4.0/gtk.css, which both win. Off with High
 *   Contrast (libadwaita's own colours for it).
 * - Glass, GTK 4.24 or newer with libadwaita: it marks each window that
 *   shows a sidebar next to its content (AdwNavigationSplitView or
 *   AdwOverlaySplitView, not collapsed) with the style class
 *   `xeeonos-glass` (an overlay split view only while its sidebar is shown:
 *   a hidden one, as the properties of Image Viewer, is no sidebar);
 *   glass.css then makes the window's background clear, the content opaque
 *   and the sidebar a veil with a backdrop blur, which GTK hands to GNOME
 *   Shell (Wayland protocol ext-background-effect-v1, GNOME 51): GNOME
 *   blurs what is behind the sidebar. An older GTK cannot ask for it.
 * - GTK 3: GTK 3 follows neither dark mode nor the accent colour, only the
 *   name of a theme. While the user's theme is one of XeeonOS's
 *   (desktop/gtk3), the program uses XeeonOS-<accent>[-dark] for the
 *   system's settings (read from the settings portal, as Flatpak
 *   applications see them too), in this program alone: nothing is written
 *   anywhere. Any other theme, GTK_THEME or High Contrast: left as it is.
 *
 * Ptyxis (the terminal) gets the XeeonOS palette among its own (a resource
 * under /org/gnome/Ptyxis/palettes, from /usr/share/xeeonos/ptyxis).
 *
 * It links only GLib: GTK and libadwaita, when the program has them, are
 * found by name (dlsym), so the module never loads them into a program
 * that has none (GNOME Shell itself, any GLib service), and the same file
 * works in every Flatpak runtime (only stable API is used).
 *
 * ~/.config/xeeonos/glass/glass.conf (written by XeeonOS Shell from the
 * settings of Settings > Appearance > Glass, read only here):
 *   [Glass]
 *   Sidebars=true            false: no window is marked
 *
 * SPDX-License-Identifier: GPL-3.0-or-later */

#include <dlfcn.h>
#include <gio/gio.h>
#include <string.h>

#define CLASS "xeeonos-glass"

static struct {
    GType (*widget_type) (void);
    GType (*window_type) (void);
    gboolean (*is_initialized) (void);
    gpointer (*get_root) (gpointer widget);
    gboolean (*get_mapped) (gpointer widget);
    gpointer (*first_child) (gpointer widget);
    gpointer (*next_sibling) (gpointer widget);
    void (*add_class) (gpointer widget, const char *name);
    void (*remove_class) (gpointer widget, const char *name);
    gboolean (*has_class) (gpointer widget, const char *name);
    GListModel *(*toplevels) (void);
    guint (*minor_version) (void);
    /* libadwaita, found once the program has loaded it */
    GType (*navigation_type) (void);
    GType (*overlay_type) (void);
    gpointer (*style_manager) (void);
} fn;

/* GTK 4's style sheets. */
static struct {
    gpointer (*provider_new) (void);
    void (*load_path) (gpointer provider, const char *path);
    void (*load_string) (gpointer provider, const char *text);
    void (*add_for_display) (gpointer display, gpointer provider, guint priority);
    gpointer (*display) (void);
    gpointer (*settings) (gpointer display);
} css;

/* GTK 3, found by its own name. */
static struct {
    gpointer (*settings) (void);
    void (*reset) (gpointer settings, const char *name);
} gtk3;

static gboolean sidebars_on;     /* from glass.conf */
static gboolean high_contrast;   /* libadwaita's, the system's setting */
static gboolean watching_style;
static char *dir;                /* ~/.config/xeeonos/glass */
static GFileMonitor *monitor;
static GHashTable *pending;      /* windows to check again, at idle */
static guint pending_id;

/* GTK and libadwaita, once the program has them: a Python or JavaScript
 * program loads them after GIO (so after this module), and may load them so
 * that their names are not seen by everyone (RTLD_LOCAL): then they are
 * asked for by their own names. */
static void *gtk_library, *adw_library;

static gpointer
sym (const char *name)
{
    gpointer found = dlsym (RTLD_DEFAULT, name);
    if (!found && gtk_library)
        found = dlsym (gtk_library, name);
    if (!found && adw_library)
        found = dlsym (adw_library, name);
    return found;
}

static gboolean
find_gtk (void)
{
    fn.widget_type = sym ("gtk_widget_get_type");
    fn.window_type = sym ("gtk_window_get_type");
    fn.is_initialized = sym ("gtk_is_initialized");
    fn.get_root = sym ("gtk_widget_get_root");
    fn.get_mapped = sym ("gtk_widget_get_mapped");
    fn.first_child = sym ("gtk_widget_get_first_child");
    fn.next_sibling = sym ("gtk_widget_get_next_sibling");
    fn.add_class = sym ("gtk_widget_add_css_class");
    fn.remove_class = sym ("gtk_widget_remove_css_class");
    fn.has_class = sym ("gtk_widget_has_css_class");
    fn.toplevels = sym ("gtk_window_get_toplevels");
    fn.minor_version = sym ("gtk_get_minor_version");
    css.provider_new = sym ("gtk_css_provider_new");
    css.load_path = sym ("gtk_css_provider_load_from_path");
    css.load_string = sym ("gtk_css_provider_load_from_string");
    css.add_for_display = sym ("gtk_style_context_add_provider_for_display");
    css.display = sym ("gdk_display_get_default");
    css.settings = sym ("gtk_settings_get_for_display");
    /* All of GTK 4, or nothing (GTK 3 has no gtk_widget_add_css_class). */
    return fn.widget_type && fn.window_type && fn.is_initialized && fn.get_root &&
           fn.get_mapped && fn.first_child && fn.next_sibling && fn.add_class &&
           fn.remove_class && fn.has_class && fn.toplevels && fn.minor_version &&
           css.provider_new && css.load_path && css.load_string && css.add_for_display &&
           css.display && css.settings;
}

static gboolean
find_adw (void)
{
    if (fn.navigation_type)
        return TRUE;
    if (!adw_library)
        adw_library = dlopen ("libadwaita-1.so.0", RTLD_LAZY | RTLD_NOLOAD);
    fn.navigation_type = sym ("adw_navigation_split_view_get_type");
    fn.overlay_type = sym ("adw_overlay_split_view_get_type");
    fn.style_manager = sym ("adw_style_manager_get_default");
    if (!fn.navigation_type || !fn.overlay_type || !fn.style_manager) {
        fn.navigation_type = NULL;
        return FALSE;
    }
    return TRUE;
}

static gboolean
is_split_view (gpointer object)
{
    return find_adw () &&
           (G_TYPE_CHECK_INSTANCE_TYPE (object, fn.navigation_type ()) ||
            G_TYPE_CHECK_INSTANCE_TYPE (object, fn.overlay_type ()));
}

static void
read_conf (void)
{
    g_autoptr (GKeyFile) file = g_key_file_new ();
    g_autofree char *path = g_build_filename (dir, "glass.conf", NULL);
    sidebars_on = FALSE;
    if (g_key_file_load_from_file (file, path, G_KEY_FILE_NONE, NULL))
        sidebars_on = g_key_file_get_boolean (file, "Glass", "Sidebars", NULL);
}

/* The split view showing a sidebar next to the content somewhere in the
 * window, or NULL. */
static gpointer
find_sidebar (gpointer widget)
{
    if (!fn.get_mapped (widget))
        return NULL;
    if (is_split_view (widget)) {
        gboolean collapsed = TRUE, shown = TRUE;
        g_object_get (widget, "collapsed", &collapsed, NULL);
        /* An overlay split view can hide its sidebar without collapsing
         * (Image Viewer opens with its properties hidden). */
        if (G_TYPE_CHECK_INSTANCE_TYPE (widget, fn.overlay_type ()))
            g_object_get (widget, "show-sidebar", &shown, NULL);
        if (!collapsed && shown)
            return widget;
    }
    for (gpointer child = fn.first_child (widget); child; child = fn.next_sibling (child)) {
        gpointer view = find_sidebar (child);
        if (view)
            return view;
    }
    return NULL;
}

/* For Test desktop, and anyone who wonders: one line in the journal,
 * straight to it (an application may set a log writer of its own that drops
 * it: Settings does), else on stderr. What every application does at its
 * start (colours, GTK 3 theme) only at the debug level. */
static void
note (const char *priority, const char *format, ...) G_GNUC_PRINTF (2, 3);

static void
note (const char *priority, const char *format, ...)
{
    va_list args;
    va_start (args, format);
    g_autofree char *text = g_strdup_vprintf (format, args);
    va_end (args);
    const GLogField fields[] = {
        { "MESSAGE", text, -1 },
        { "PRIORITY", priority, -1 },
        { "GLIB_DOMAIN", "xeeonos-glass", -1 },
    };
    if (g_log_writer_journald (G_LOG_LEVEL_INFO, fields, G_N_ELEMENTS (fields), NULL) !=
        G_LOG_WRITER_HANDLED)
        g_printerr ("%s\n", text);
}

/* The application's id, for those lines. */
static const char *
app_id (void)
{
    const char *id = g_getenv ("FLATPAK_ID");
    GApplication *app = g_application_get_default ();
    if (!id && app)
        id = g_application_get_application_id (app);
    if (!id)
        id = g_get_prgname ();
    return id ? id : "?";
}

static void
note_marked (void)
{
    note ("6", "XeeonOS glass: a window of %s has glass (GTK 4.%u)", app_id (), fn.minor_version ());
}

static void queue_window (gpointer window);

static void
check_window (gpointer window)
{
    gboolean glass = sidebars_on && !high_contrast && find_sidebar (window) != NULL;
    if (glass && !fn.has_class (window, CLASS)) {
        fn.add_class (window, CLASS);
        note_marked ();
    }
    else if (!glass && fn.has_class (window, CLASS))
        fn.remove_class (window, CLASS);
}

static gboolean
check_pending (gpointer data)
{
    GHashTableIter iter;
    gpointer window;
    pending_id = 0;
    g_hash_table_iter_init (&iter, pending);
    while (g_hash_table_iter_next (&iter, &window, NULL))
        check_window (window);
    g_hash_table_remove_all (pending);
    return G_SOURCE_REMOVE;
}

/* Checked at idle: a split view that unmaps is still mapped while its
 * signal runs, and many changes come together. */
static void
queue_window (gpointer window)
{
    if (!window || !G_TYPE_CHECK_INSTANCE_TYPE (window, fn.window_type ()))
        return;
    g_hash_table_add (pending, g_object_ref (window));
    if (!pending_id)
        pending_id = g_idle_add (check_pending, NULL);
}

static void
check_all (void)
{
    GListModel *list = fn.toplevels ();
    guint n = g_list_model_get_n_items (list);
    for (guint i = 0; i < n; i++) {
        g_autoptr (GObject) window = g_list_model_get_item (list, i);
        queue_window (window);
    }
}

static void
on_view_changed (GObject *view, GParamSpec *pspec, gpointer data)
{
    queue_window (fn.get_root (view));
}

static void
on_view_unmap (gpointer view, gpointer data)
{
    queue_window (fn.get_root (view));
}

static void
on_high_contrast (GObject *manager, GParamSpec *pspec, gpointer data)
{
    g_object_get (manager, "high-contrast", &high_contrast, NULL);
    check_all ();
}

/* Every widget that maps passes here: split views are followed from
 * then on (folded or unfolded, unmapped). */
static gboolean
on_map (GSignalInvocationHint *hint, guint n, const GValue *values, gpointer data)
{
    gpointer widget = g_value_get_object (&values[0]);
    if (!is_split_view (widget))
        return TRUE;
    if (!watching_style) {
        watching_style = TRUE;
        GObject *manager = fn.style_manager ();
        g_object_get (manager, "high-contrast", &high_contrast, NULL);
        g_signal_connect (manager, "notify::high-contrast", G_CALLBACK (on_high_contrast), NULL);
    }
    if (!g_object_get_data (widget, CLASS)) {
        g_object_set_data (widget, CLASS, GINT_TO_POINTER (1));
        g_signal_connect (widget, "notify::collapsed", G_CALLBACK (on_view_changed), NULL);
        if (G_TYPE_CHECK_INSTANCE_TYPE (widget, fn.overlay_type ()))
            g_signal_connect (widget, "notify::show-sidebar", G_CALLBACK (on_view_changed), NULL);
        g_signal_connect (widget, "unmap", G_CALLBACK (on_view_unmap), NULL);
    }
    queue_window (fn.get_root (widget));
    return TRUE;
}

static void
on_conf_changed (GFileMonitor *m, GFile *file, GFile *other, GFileMonitorEvent event, gpointer data)
{
    if (event != G_FILE_MONITOR_EVENT_CHANGES_DONE_HINT && event != G_FILE_MONITOR_EVENT_CREATED &&
        event != G_FILE_MONITOR_EVENT_DELETED && event != G_FILE_MONITOR_EVENT_RENAMED &&
        event != G_FILE_MONITOR_EVENT_MOVED_IN)
        return;
    read_conf ();
    check_all ();
}

/* Glass, GTK 4.24 or newer. */
static void
start_glass (void)
{
    dir = g_build_filename (g_get_home_dir (), ".config", "xeeonos", "glass", NULL);
    pending = g_hash_table_new_full (NULL, NULL, g_object_unref, NULL);
    read_conf ();
    g_autoptr (GFile) conf = g_file_new_build_filename (dir, "glass.conf", NULL);
    monitor = g_file_monitor_file (conf, G_FILE_MONITOR_WATCH_MOVES, NULL, NULL);
    if (monitor)
        g_signal_connect (monitor, "changed", G_CALLBACK (on_conf_changed), NULL);
    g_type_class_ref (fn.widget_type ());
    guint map = g_signal_lookup ("map", fn.widget_type ());
    if (map)
        g_signal_add_emission_hook (map, 0, on_map, NULL, NULL);
    /* Windows already up (shown before the main loop ran). */
    check_all ();
}

/* --- Colours and the glass's style (GTK 4) -------------------------------- */

/* Where the style sheets are: /usr, or the copy that a Flatpak application
 * can see (xeeonos-flatpak-glass.service). */
static char *
style_path (const char *name)
{
    gboolean flatpak = g_file_test ("/.flatpak-info", G_FILE_TEST_EXISTS);
    return g_build_filename (flatpak ? "/var/lib/xeeonos/gtk-4.0" : "/usr/share/xeeonos/gtk-4.0", name, NULL);
}

/* Above libadwaita (THEME, 200) and below the application's own style
 * (APPLICATION, 600) and the user's gtk.css (USER, 800): theirs win. */
#define COLOURS_PRIORITY 300
/* The glass as the user's gtk.css used to bring it: above the
 * application's own style, which could otherwise paint the content opaque
 * up to the sidebar again; the user's gtk.css still wins. */
#define GLASS_PRIORITY 799

static gpointer colours;   /* the provider of xeeonos.css */

/* High Contrast: libadwaita's own colours, ours would undo it. */
static void
load_colours (GObject *settings, GParamSpec *pspec, gpointer data)
{
    int contrast = 0;
    g_object_get (settings, "gtk-interface-contrast", &contrast, NULL);
    if (contrast == 2) /* GTK_INTERFACE_CONTRAST_MORE */
        css.load_string (colours, "");
    else {
        g_autofree char *path = style_path ("xeeonos.css");
        css.load_path (colours, path);
    }
}

/* A style sheet for the whole program, its @media (prefers-color-scheme)
 * following the system as GTK's own do. */
static gpointer
add_style (gpointer display, GObject *settings, guint priority)
{
    gpointer provider = css.provider_new ();
    g_object_bind_property (settings, "gtk-interface-color-scheme", provider, "prefers-color-scheme",
                            G_BINDING_SYNC_CREATE);
    g_object_bind_property (settings, "gtk-interface-contrast", provider, "prefers-contrast",
                            G_BINDING_SYNC_CREATE);
    css.add_for_display (display, provider, priority);
    return provider;
}

static void
start_gtk4 (gpointer display)
{
    guint minor = fn.minor_version ();
    /* Before 4.20, GTK knows no @media (prefers-color-scheme): the light
     * colours would stay in dark mode. Plain Adwaita there. */
    if (minor < 20)
        return;
    GObject *settings = css.settings (display);
    colours = add_style (display, settings, COLOURS_PRIORITY);
    load_colours (settings, NULL, NULL);
    note ("7", "XeeonOS glass: colours for %s (GTK 4.%u)", app_id (), minor);
    g_signal_connect (settings, "notify::gtk-interface-contrast", G_CALLBACK (load_colours), NULL);
    if (minor < 24)
        return;
    g_autofree char *path = style_path ("glass.css");
    css.load_path (add_style (display, settings, GLASS_PRIORITY), path);
    start_glass ();
}

/* --- GTK 3: the theme for dark mode and the accent colour ------------------ */

/* GNOME's accent colours (libadwaita's adw-accent-color.c): one theme each
 * in desktop/gtk3. */
static const char *const accents[] = {
    "blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "slate", NULL,
};

static struct {
    char *theme;          /* the user's gtk-theme */
    char *accent;         /* the accent colour's name */
    gboolean dark;        /* org.freedesktop.appearance color-scheme 1 */
    gboolean contrast;    /* org.freedesktop.appearance contrast 1 */
    gboolean ours;        /* gtk-theme-name set by us in this program */
} look;

static void
apply_gtk3 (void)
{
    gpointer settings = gtk3.settings ();
    if (!settings || !look.theme)
        return;
    if (!g_str_has_prefix (look.theme, "XeeonOS") || look.contrast) {
        /* The user's theme, or High Contrast: GTK's own choice. */
        if (look.ours)
            gtk3.reset (settings, "gtk-theme-name");
        look.ours = FALSE;
        return;
    }
    const char *accent = "slate";
    if (look.accent && g_strv_contains (accents, look.accent))
        accent = look.accent;
    g_autofree char *name = g_strdup_printf ("XeeonOS-%s%s", accent, look.dark ? "-dark" : "");
    g_autofree char *now = NULL;
    g_object_get (settings, "gtk-theme-name", &now, NULL);
    if (g_strcmp0 (now, name) != 0) {
        g_object_set (settings, "gtk-theme-name", name, NULL);
        note ("7", "XeeonOS glass: GTK 3 theme %s for %s", name, app_id ());
    }
    look.ours = TRUE;
}

/* One setting from the portal, as ReadAll and SettingChanged give it. */
static void
take_setting (const char *namespace, const char *key, GVariant *value)
{
    g_autoptr (GVariant) v = g_variant_is_of_type (value, G_VARIANT_TYPE_VARIANT)
                                 ? g_variant_get_variant (value) : g_variant_ref (value);
    if (strcmp (namespace, "org.gnome.desktop.interface") == 0) {
        if (strcmp (key, "gtk-theme") == 0 && g_variant_is_of_type (v, G_VARIANT_TYPE_STRING)) {
            g_free (look.theme);
            look.theme = g_variant_dup_string (v, NULL);
        }
        else if (strcmp (key, "accent-color") == 0 && g_variant_is_of_type (v, G_VARIANT_TYPE_STRING)) {
            g_free (look.accent);
            look.accent = g_variant_dup_string (v, NULL);
        }
    }
    else if (strcmp (namespace, "org.freedesktop.appearance") == 0 &&
             g_variant_is_of_type (v, G_VARIANT_TYPE_UINT32)) {
        if (strcmp (key, "color-scheme") == 0)
            look.dark = g_variant_get_uint32 (v) == 1;
        else if (strcmp (key, "contrast") == 0)
            look.contrast = g_variant_get_uint32 (v) == 1;
    }
}

static void
on_setting_changed (GDBusConnection *bus, const char *sender, const char *path, const char *iface,
                    const char *signal, GVariant *params, gpointer data)
{
    const char *namespace, *key;
    g_autoptr (GVariant) value = NULL;
    if (!g_variant_is_of_type (params, G_VARIANT_TYPE ("(ssv)")))
        return;
    g_variant_get (params, "(&s&sv)", &namespace, &key, &value);
    take_setting (namespace, key, value);
    apply_gtk3 ();
}

static void
on_read_all (GObject *bus, GAsyncResult *result, gpointer data)
{
    g_autoptr (GVariant) reply = g_dbus_connection_call_finish (G_DBUS_CONNECTION (bus), result, NULL);
    if (!reply)
        return;
    g_autoptr (GVariantIter) namespaces = NULL;
    const char *namespace;
    GVariantIter *keys;
    g_variant_get (reply, "(a{sa{sv}})", &namespaces);
    while (g_variant_iter_next (namespaces, "{&sa{sv}}", &namespace, &keys)) {
        const char *key;
        GVariant *value;
        while (g_variant_iter_next (keys, "{&sv}", &key, &value)) {
            take_setting (namespace, key, value);
            g_variant_unref (value);
        }
        g_variant_iter_free (keys);
    }
    apply_gtk3 ();
}

static void
start_gtk3 (void)
{
    /* GTK_THEME (the user's, for this program) wins over every setting. */
    if (g_getenv ("GTK_THEME"))
        return;
    gtk3.settings = sym ("gtk_settings_get_default");
    gtk3.reset = sym ("gtk_settings_reset_property");
    if (!gtk3.settings || !gtk3.reset)
        return;
    g_autoptr (GDBusConnection) bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, NULL);
    if (!bus)
        return;
    g_dbus_connection_signal_subscribe (bus, "org.freedesktop.portal.Desktop",
                                        "org.freedesktop.portal.Settings", "SettingChanged",
                                        "/org/freedesktop/portal/desktop", NULL,
                                        G_DBUS_SIGNAL_FLAGS_NONE, on_setting_changed, NULL, NULL);
    const char *const namespaces[] = { "org.gnome.desktop.interface", "org.freedesktop.appearance", NULL };
    g_dbus_connection_call (bus, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
                            "org.freedesktop.portal.Settings", "ReadAll",
                            g_variant_new ("(^as)", namespaces), G_VARIANT_TYPE ("(a{sa{sv}})"),
                            G_DBUS_CALL_FLAGS_NONE, 5000, NULL, on_read_all, NULL);
}

/* --- Start ---------------------------------------------------------------- */

/* From the main loop: GTK, once it has a display. A program that loads GTK
 * later than GIO (Python, JavaScript) has it by now. */
static gboolean
start (gpointer data)
{
    static int tries;
    if (!gtk_library)
        gtk_library = dlopen ("libgtk-4.so.1", RTLD_LAZY | RTLD_NOLOAD);
    if (find_gtk ()) {
        if (fn.is_initialized () && css.display ()) {
            start_gtk4 (css.display ());
            return G_SOURCE_REMOVE;
        }
    }
    else {
        void *gtk3_library = dlopen ("libgtk-3.so.0", RTLD_LAZY | RTLD_NOLOAD);
        if (gtk3_library) {
            gtk_library = gtk3_library;
            gpointer (*display) (void) = sym ("gdk_display_get_default");
            if (display && display ()) {
                start_gtk3 ();
                return G_SOURCE_REMOVE;
            }
            gtk_library = NULL;
            dlclose (gtk3_library);
        }
    }
    /* Not a GTK program after all, or GTK not up yet: a few more looks,
     * quick at first. */
    if (++tries < 40)
        g_timeout_add (tries < 20 ? 50 : 500, start, NULL);
    return G_SOURCE_REMOVE;
}

/* Ptyxis: the XeeonOS palette, as one of its own (it lists the palettes
 * under /org/gnome/Ptyxis/palettes in its resources). Before Ptyxis reads
 * its settings: GIO loads this module first. */
static void
add_palette (void)
{
    g_autofree char *exe = g_file_read_link ("/proc/self/exe", NULL);
    if (!exe || g_strcmp0 (strrchr (exe, '/'), "/ptyxis") != 0)
        return;
    GResource *resource = g_resource_load ("/usr/share/xeeonos/ptyxis/palettes.gresource", NULL);
    if (resource) {
        g_resources_register (resource);
        note ("7", "XeeonOS glass: the XeeonOS palette for Ptyxis");
    }
}

G_MODULE_EXPORT void
g_io_module_load (GIOModule *module)
{
    static gboolean loaded;
    if (loaded)
        return;
    loaded = TRUE;
    /* Never unloaded: our hooks stay in GTK. */
    g_type_module_use (G_TYPE_MODULE (module));
    add_palette ();
    g_idle_add_full (G_PRIORITY_HIGH, start, NULL, NULL);
}

G_MODULE_EXPORT void
g_io_module_unload (GIOModule *module)
{
}
