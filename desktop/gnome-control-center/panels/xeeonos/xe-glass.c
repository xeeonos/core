/*
 * Appearance > Glass Effect (docs/desktop.md, "Glass"): the row in GNOME's
 * Appearance panel (patches/0006-glass-effect-row.patch) and its page.
 *
 * The page only writes GSettings (io.github.xeeonos.desktop): XeeonOS Shell
 * reads them, draws the glass and tells the windows of apps designed for
 * GNOME whether their sidebar may be glass (~/.config/xeeonos/glass).
 * With High Contrast on (Accessibility) the Shell turns all glass off; the
 * page says so.
 *
 * Copyright 2026 The XeeonOS authors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include <config.h>

#include <glib/gi18n-lib.h>

#include "cc-list-row.h"
#include "xeeonos.h"

#define GLASS_SCHEMA "io.github.xeeonos.desktop"
#define A11Y_SCHEMA "org.gnome.desktop.a11y.interface"

typedef struct {
    GSettings *settings;
    GSettings *a11y;
    AdwPreferencesGroup *master;
} GlassPage;

static void
glass_page_free (gpointer data)
{
    GlassPage *page = data;

    g_signal_handlers_disconnect_by_data (page->settings, page);
    g_signal_handlers_disconnect_by_data (page->a11y, page);
    g_clear_object (&page->settings);
    g_clear_object (&page->a11y);
    g_free (page);
}

static gboolean
glass_available (void)
{
    g_autoptr(GSettingsSchema) schema =
        g_settings_schema_source_lookup (g_settings_schema_source_get_default (), GLASS_SCHEMA, TRUE);

    return schema != NULL;
}

/* ---- the page ---- */

static void
high_contrast_changed (GlassPage *page)
{
    adw_preferences_group_set_description (page->master,
                                           g_settings_get_boolean (page->a11y, "high-contrast")
                                               ? XE_("Off while High Contrast is on (Accessibility)")
                                               : NULL);
}

static GtkWidget *
part_row (GlassPage *page, AdwPreferencesGroup *group, const char *key, const char *title, const char *subtitle)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (row), TRUE);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (page->settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
    return row;
}

static AdwNavigationPage *
glass_page_new (void)
{
    AdwPreferencesPage *prefs;
    AdwNavigationPage *nav = xe_page_new (XE_("Glass Effect"), "xeeonos-glass", &prefs);
    GlassPage *page = g_new0 (GlassPage, 1);
    AdwPreferencesGroup *where;
    GtkWidget *master;

    g_object_set_data_full (G_OBJECT (nav), "xe-glass", page, glass_page_free);
    page->settings = g_settings_new (GLASS_SCHEMA);
    page->a11y = g_settings_new (A11Y_SCHEMA);

    page->master = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    master = part_row (page, page->master, "glass", XE_("_Glass Effect"),
                       XE_("Blurred background behind the parts chosen below"));
    adw_preferences_page_add (prefs, page->master);
    g_signal_connect_swapped (page->a11y, "changed::high-contrast", G_CALLBACK (high_contrast_changed), page);
    high_contrast_changed (page);

    where = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    /* TRANSLATORS: title of the group of the parts of the desktop that can be glass. */
    adw_preferences_group_set_title (where, XE_("Where"));
    part_row (page, where, "glass-top-bar", XE_("_Top Bar"), XE_("Over the background, when no window touches it"));
    part_row (page, where, "glass-dock", XE_("_Dock"), NULL);
    part_row (page, where, "glass-menus", XE_("_Menus"), XE_("Quick settings, calendar and the menus of the top bar"));
    part_row (page, where, "glass-overview", XE_("_Overview and App Grid"), NULL);
    part_row (page, where, "glass-sidebars", XE_("Window _Sidebars"), XE_("Only in apps designed for GNOME"));
    g_object_bind_property (master, "active", where, "sensitive", G_BINDING_SYNC_CREATE);
    adw_preferences_page_add (prefs, where);
    return nav;
}

/* ---- the row in Appearance ---- */

static void
row_update (GtkWidget *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "xe-settings");
    GSettings *a11y = g_object_get_data (G_OBJECT (row), "xe-a11y");
    const char *state;

    if (!g_settings_get_boolean (settings, "glass"))
        state = XE_C ("glass", "Off");
    else if (g_settings_get_boolean (a11y, "high-contrast"))
        /* TRANSLATORS: the glass effect is on, but High Contrast turns it off. */
        state = XE_("Off: High Contrast");
    else
        state = XE_C ("glass", "On");
    g_object_set (row, "secondary-label", state, NULL);
}

void
xeeonos_background_panel_extend (CcPanel *panel)
{
    AdwPreferencesPage *prefs = xe_find_prefs (GTK_WIDGET (panel));
    AdwPreferencesGroup *group;
    GtkWidget *row;
    GSettings *settings, *a11y;

    xe_init ();
    if (prefs == NULL) {
        g_warning ("XeeonOS: no preferences page in the Appearance panel");
        return;
    }
    if (!glass_available ()) {
        g_warning ("XeeonOS: schema %s missing, no Glass Effect row", GLASS_SCHEMA);
        return;
    }
    cc_panel_add_subpage (panel, "xeeonos-glass", glass_page_new ());

    row = xe_link_row (XE_("_Glass Effect"), XE_("Blur behind the top bar, dock, menus and sidebars"), NULL,
                       "xeeonos-glass");
    settings = g_settings_new (GLASS_SCHEMA);
    a11y = g_settings_new (A11Y_SCHEMA);
    g_object_set_data_full (G_OBJECT (row), "xe-settings", settings, g_object_unref);
    g_object_set_data_full (G_OBJECT (row), "xe-a11y", a11y, g_object_unref);
    g_signal_connect_object (settings, "changed::glass", G_CALLBACK (row_update), row, G_CONNECT_SWAPPED);
    g_signal_connect_object (a11y, "changed::high-contrast", G_CALLBACK (row_update), row, G_CONNECT_SWAPPED);
    row_update (row);

    group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    adw_preferences_group_add (group, row);
    /* After Style and Accent Color, before Background. */
    adw_preferences_page_insert (prefs, group, 2);
}
