// Who may see a title (data-model.md, "title_overrides"): its section is active, the owner has not
// hidden it, and any temporary hiding (from the reports screen) has passed. One rule, used by
// playback (T042) and browsing (T045), so a decision about it is one change.

/** SQL condition over titles t, sections s and the LEFT JOINed title_overrides o; one parameter: now (s). */
export const VISIBLE_SQL = "s.status = 'active' AND COALESCE(o.hidden, 0) = 0 AND (o.hidden_until IS NULL OR o.hidden_until <= ?)";

/** The joins VISIBLE_SQL needs, after "FROM titles t". */
export const VISIBLE_JOINS = 'JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id';
