-- Store only the full-text index. The normalized mail tables remain the
-- source of truth and provide the result metadata/body when a hit is opened.
CREATE VIRTUAL TABLE email_search_fts USING fts5(
    subject,
    participants,
    body,
    attachment_names,
    labels,
    content = '',
    contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
);

-- Remove search entries for individual and cascading/bulk message deletes.
CREATE TRIGGER delete_email_search_entry
AFTER DELETE ON messages
BEGIN
    DELETE FROM email_search_fts WHERE rowid = OLD.id;
END;

-- Backfill mail already cached before this migration. HTML is used only when
-- no plain-text body exists so HTML-only messages remain searchable.
INSERT INTO email_search_fts (
    rowid,
    subject,
    participants,
    body,
    attachment_names,
    labels
)
SELECT
    m.id,
    COALESCE(m.subject, ''),
    COALESCE((
        SELECT group_concat(value, ' ')
        FROM (
            SELECT trim(COALESCE(a.name, '') || ' ' || a.address) AS value
            FROM message_addresses a
            WHERE a.message_id = m.id
            ORDER BY a.kind, a.position
        )
    ), ''),
    COALESCE(NULLIF(c.text_body, ''), NULLIF(c.html_body, ''), m.preview, ''),
    COALESCE((
        SELECT group_concat(filename, ' ')
        FROM (
            SELECT mp.filename AS filename
            FROM mime_parts mp
            WHERE mp.message_id = m.id
              AND mp.filename IS NOT NULL
            ORDER BY mp.section
        )
    ), ''),
    COALESCE((
        SELECT group_concat(name, ' ')
        FROM (
            SELECT l.name AS name
            FROM message_labels ml
            JOIN labels l ON l.id = ml.label_id
            WHERE ml.message_id = m.id
            ORDER BY l.name
        )
    ), '')
FROM messages m
LEFT JOIN message_content c ON c.message_id = m.id;
