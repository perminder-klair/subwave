// The admin Dash's layout: which widgets are on the page, in what order, and
// how wide. One per station, so every device the operator signs in on shows the
// same page. The phone, one column wide, may keep an order of its own.
//
// The station stores the ids without judging them. Which widgets exist is the
// console's business (web: admin/dash/widgets/registry.tsx), and one it doesn't
// know, from a newer release or a widget since removed, is skipped when the page
// is drawn and kept in the file.
//
// Zod only: this file is mirrored into the admin bundle.
import { z } from 'zod';

/** Shares of a row: three small fill one, so do a large and a medium. */
export const DASH_WIDGET_SIZES = ['small', 'medium', 'large', 'full'] as const;
export type DashWidgetSize = (typeof DASH_WIDGET_SIZES)[number];

export const DASH_LAYOUT_MAX_WIDGETS = 100;

const dashWidgetIdSchema = z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,63}$/, 'is not a widget id');

export const dashPlacementSchema = z.object({
  id: dashWidgetIdSchema,
  size: z.enum(DASH_WIDGET_SIZES),
});
export type DashPlacement = z.infer<typeof dashPlacementSchema>;

const allDifferent = (ids: string[]) => new Set(ids).size === ids.length;

export const dashLayoutSchema = z.object({
  widgets: z.array(dashPlacementSchema).max(DASH_LAYOUT_MAX_WIDGETS)
    .refine(rows => allDifferent(rows.map(r => r.id)), 'names a widget twice'),
  /** The phone's order. Null follows `widgets`. */
  phone: z.array(dashWidgetIdSchema).max(DASH_LAYOUT_MAX_WIDGETS)
    .refine(allDifferent, 'names a widget twice')
    .nullable(),
});
export type DashLayout = z.infer<typeof dashLayoutSchema>;

/** PUT /dash/layout. Null is a station that never changed its Dash, which keeps
 *  following the console's default. `base` is the layout the edit started from:
 *  a save is refused when the station's has changed since. Without it the save
 *  lands whatever is stored. */
export const dashLayoutBodySchema = z.object({
  layout: dashLayoutSchema.nullable(),
  base: dashLayoutSchema.nullable().optional(),
});
export type DashLayoutBody = z.infer<typeof dashLayoutBodySchema>;
