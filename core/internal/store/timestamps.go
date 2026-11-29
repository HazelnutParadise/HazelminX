package store

import (
	"context"
	"database/sql"
	"fmt"
)

// fixedWidthTables are the tables whose time columns were written with
// RFC3339Nano before ticket 120.
var fixedWidthTables = []string{
	"jobs", "job_events",
	"users", "role_assignments", "sessions", "audit_events",
	"totp_credentials", "webauthn_credentials", "recovery_codes",
}

// rfc3339UTC matches a UTC RFC 3339 value with zero to eight fraction digits;
// a value that already has nine is left alone.
const rfc3339UTC = `[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]*Z`

// fixedWidthTimestamps pads every time value of fixedWidthTables to nine
// fraction digits. A column counts as a time column when it is TEXT and is
// named "at" or ends in "_at".
func fixedWidthTimestamps(ctx context.Context, tx *sql.Tx) error {
	for _, table := range fixedWidthTables {
		rows, err := tx.QueryContext(ctx, `SELECT name FROM pragma_table_info(?) WHERE upper(type)='TEXT' AND (name='at' OR name LIKE '%\_at' ESCAPE '\')`, table)
		if err != nil {
			return err
		}
		var cols []string
		for rows.Next() {
			var c string
			if err := rows.Scan(&c); err != nil {
				rows.Close()
				return err
			}
			cols = append(cols, c)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		for _, c := range cols {
			q := fmt.Sprintf(`UPDATE %[1]q SET %[2]q = CASE
				WHEN length(%[2]q)=20 THEN substr(%[2]q,1,19) || '.000000000Z'
				ELSE substr(%[2]q,1,20) || substr(substr(%[2]q,21,length(%[2]q)-21) || '000000000',1,9) || 'Z' END
				WHERE %[2]q GLOB ? AND length(%[2]q) < 30
				  AND (length(%[2]q)=20 OR (substr(%[2]q,20,1)='.' AND substr(%[2]q,21,length(%[2]q)-21) NOT GLOB '*[^0-9]*'))`, table, c)
			if _, err := tx.ExecContext(ctx, q, rfc3339UTC); err != nil {
				return fmt.Errorf("fixed-width timestamps: %s.%s: %w", table, c, err)
			}
		}
	}
	return nil
}
