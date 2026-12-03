use rusqlite::{params, OptionalExtension};
use storage::{PublicFile, PublicFileStore, StoreError};

use crate::{backend, SqliteStorage};

impl PublicFileStore for SqliteStorage {
    fn create_public_file(&self, file: &PublicFile) -> Result<(), StoreError> {
        self.lock()
            .execute(
                "INSERT INTO public_files (id, workspace, path, content_type, created_at, owned_snapshot) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    file.id,
                    file.workspace,
                    file.path,
                    file.content_type,
                    file.created_at,
                    file.owned_snapshot
                ],
            )
            .map_err(backend)?;
        Ok(())
    }

    fn public_file(&self, id: &str) -> Result<Option<PublicFile>, StoreError> {
        self.lock()
            .query_row(
                "SELECT id, workspace, path, content_type, created_at, owned_snapshot FROM public_files WHERE id = ?1",
                [id],
                |row| {
                    Ok(PublicFile {
                        id: row.get(0)?,
                        workspace: row.get(1)?,
                        path: row.get(2)?,
                        content_type: row.get(3)?,
                        created_at: row.get(4)?,
                        owned_snapshot: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(backend)
    }

    fn update_public_file(&self, file: &PublicFile) -> Result<bool, StoreError> {
        let rows = self
            .lock()
            .execute(
                "UPDATE public_files SET path = ?1, content_type = ?2, owned_snapshot = ?3 WHERE id = ?4 AND workspace = ?5",
                params![
                    file.path,
                    file.content_type,
                    file.owned_snapshot,
                    file.id,
                    file.workspace
                ],
            )
            .map_err(backend)?;
        Ok(rows > 0)
    }

    fn remove_public_file(
        &self,
        id: &str,
        workspace: &str,
    ) -> Result<Option<PublicFile>, StoreError> {
        let mut connection = self.lock();
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(backend)?;
        let removed = transaction
            .query_row(
                "SELECT id, workspace, path, content_type, created_at, owned_snapshot FROM public_files WHERE id = ?1 AND workspace = ?2",
                params![id, workspace],
                |row| {
                    Ok(PublicFile {
                        id: row.get(0)?,
                        workspace: row.get(1)?,
                        path: row.get(2)?,
                        content_type: row.get(3)?,
                        created_at: row.get(4)?,
                        owned_snapshot: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(backend)?;
        if removed.is_some() {
            transaction
                .execute(
                    "DELETE FROM public_files WHERE id = ?1 AND workspace = ?2",
                    params![id, workspace],
                )
                .map_err(backend)?;
        }
        transaction.commit().map_err(backend)?;
        Ok(removed)
    }
}
