use rusqlite::{params, OptionalExtension};
use storage::{InboxBatch, InboxMessage, InboxStore, StoreError};

use crate::{backend, SqliteStorage};

fn json(error: serde_json::Error) -> StoreError {
    StoreError::Backend(Box::new(error))
}

type PendingRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
);

fn pending(row: PendingRow) -> Result<InboxMessage, StoreError> {
    let (
        messenger,
        guild_id,
        channel_id,
        location,
        url,
        message_id,
        author,
        date,
        text,
        attachments,
    ) = row;
    Ok(InboxMessage {
        messenger,
        guild_id,
        channel_id,
        location,
        url,
        message_id,
        author: serde_json::from_str(&author).map_err(json)?,
        date,
        text,
        attachments: serde_json::from_str(&attachments).map_err(json)?,
    })
}

impl InboxStore for SqliteStorage {
    fn push_inbox_pending(&self, message: &InboxMessage) -> Result<(), StoreError> {
        self.lock()
            .execute(
                "INSERT OR IGNORE INTO inbox_pending (
                     messenger, guild_id, channel_id, location, url, message_id,
                     author, date, text, attachments
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    message.messenger,
                    message.guild_id,
                    message.channel_id,
                    message.location,
                    message.url,
                    message.message_id,
                    serde_json::to_string(&message.author).map_err(json)?,
                    message.date,
                    message.text,
                    serde_json::to_string(&message.attachments).map_err(json)?,
                ],
            )
            .map_err(backend)?;
        Ok(())
    }

    fn mark_inbox_seen(
        &self,
        messenger: &str,
        channel_id: &str,
        message_ids: &[&str],
    ) -> Result<(), StoreError> {
        if message_ids.is_empty() {
            return Ok(());
        }
        let mut connection = self.lock();
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(backend)?;
        for message_id in message_ids {
            tx.execute(
                "DELETE FROM inbox_pending
                 WHERE messenger = ?1 AND channel_id = ?2 AND message_id = ?3",
                params![messenger, channel_id, message_id],
            )
            .map_err(backend)?;
        }
        tx.commit().map_err(backend)
    }

    fn list_inbox_pending(&self, messenger: &str) -> Result<Vec<InboxMessage>, StoreError> {
        let connection = self.lock();
        let mut statement = connection
            .prepare(
                "SELECT messenger, guild_id, channel_id, location, url, message_id,
                        author, date, text, attachments
                 FROM inbox_pending WHERE messenger = ?1 ORDER BY rowid",
            )
            .map_err(backend)?;
        let rows = statement
            .query_map([messenger], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                ))
            })
            .map_err(backend)?;
        rows.collect::<Result<Vec<PendingRow>, _>>()
            .map_err(backend)?
            .into_iter()
            .map(pending)
            .collect()
    }

    fn commit_inbox_batch(
        &self,
        batch: &InboxBatch,
        consumed_message_ids: &[&str],
    ) -> Result<Option<u64>, StoreError> {
        if consumed_message_ids.is_empty() {
            return Ok(None);
        }
        let messages = serde_json::to_string(&batch.messages).map_err(json)?;
        let mut connection = self.lock();
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(backend)?;
        let mut deleted = 0usize;
        for message_id in consumed_message_ids {
            deleted += tx
                .execute(
                    "DELETE FROM inbox_pending
                     WHERE messenger = ?1 AND channel_id = ?2 AND message_id = ?3",
                    params![batch.messenger, batch.channel_id, message_id],
                )
                .map_err(backend)?;
        }
        if deleted != consumed_message_ids.len() {
            tx.rollback().map_err(backend)?;
            return Ok(None);
        }
        tx.execute(
            "INSERT INTO inbox_batches (
                 messenger, channel_id, location, url, message_count, first_date,
                 last_date, summary, messages, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                batch.messenger,
                batch.channel_id,
                batch.location,
                batch.url,
                batch.message_count as i64,
                batch.first_date,
                batch.last_date,
                batch.summary,
                messages,
                batch.created_at
            ],
        )
        .map_err(backend)?;
        let id = tx.last_insert_rowid() as u64;
        tx.commit().map_err(backend)?;
        Ok(Some(id))
    }

    fn inbox_batch(&self, id: u64) -> Result<Option<InboxBatch>, StoreError> {
        let row = self
            .lock()
            .query_row(
                "SELECT id, messenger, channel_id, location, url, message_count,
                        first_date, last_date, summary, messages, created_at
                 FROM inbox_batches WHERE id = ?1",
                [id as i64],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, String>(8)?,
                        row.get::<_, String>(9)?,
                        row.get::<_, i64>(10)?,
                    ))
                },
            )
            .optional()
            .map_err(backend)?;
        let Some((
            id,
            messenger,
            channel_id,
            location,
            url,
            message_count,
            first_date,
            last_date,
            summary,
            messages,
            created_at,
        )) = row
        else {
            return Ok(None);
        };
        Ok(Some(InboxBatch {
            id: id as u64,
            messenger,
            channel_id,
            location,
            url,
            message_count: message_count as usize,
            first_date,
            last_date,
            summary,
            messages: serde_json::from_str(&messages).map_err(json)?,
            created_at,
        }))
    }

    fn clear_inbox_pending(&self, messenger: &str) -> Result<(), StoreError> {
        self.lock()
            .execute(
                "DELETE FROM inbox_pending WHERE messenger = ?1",
                [messenger],
            )
            .map_err(backend)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use storage::{Attachment, Checkin, CheckinStore, Person};

    fn temp_db(name: &str) -> std::path::PathBuf {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "blob-1-inbox-{name}-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("agent.db")
    }

    fn message(channel: &str, id: &str, text: &str) -> InboxMessage {
        InboxMessage {
            messenger: "discord".into(),
            guild_id: "g1".into(),
            channel_id: channel.into(),
            location: format!("Guild / #{channel}"),
            url: format!("https://discord.com/channels/g1/{channel}"),
            message_id: id.into(),
            author: Person {
                id: "u1".into(),
                name: "Chan".into(),
                bot: false,
            },
            date: format!("2026-11-30T10:00:{id}Z"),
            text: text.into(),
            attachments: vec![Attachment {
                name: "notes.txt".into(),
                content_type: Some("text/plain".into()),
                size: 12,
                url: "https://cdn.discord.com/notes".into(),
            }],
        }
    }

    fn batch(message: InboxMessage) -> InboxBatch {
        InboxBatch {
            id: 0,
            messenger: message.messenger.clone(),
            channel_id: message.channel_id.clone(),
            location: message.location.clone(),
            url: message.url.clone(),
            message_count: 1,
            first_date: message.date.clone(),
            last_date: message.date.clone(),
            summary: "Chan shared notes.".into(),
            messages: vec![message],
            created_at: 123,
        }
    }

    #[test]
    fn inbox_pending_dedupes_and_commits_only_consumed_messages_atomically() {
        let path = temp_db("roundtrip");
        let store = SqliteStorage::open(&path, None).unwrap();
        let first = message("c1", "01", "first");
        let second = message("c1", "02", "second");
        let concurrent = message("c1", "03", "concurrent");
        let other_channel = message("c2", "01", "other channel");
        let mut other_messenger = message("c1", "01", "other messenger");
        other_messenger.messenger = "slack".into();

        store.push_inbox_pending(&first).unwrap();
        store.push_inbox_pending(&first).unwrap();
        store.push_inbox_pending(&second).unwrap();
        store.push_inbox_pending(&concurrent).unwrap();
        store.push_inbox_pending(&other_channel).unwrap();
        store.push_inbox_pending(&other_messenger).unwrap();
        assert_eq!(store.list_inbox_pending("discord").unwrap().len(), 4);

        store
            .mark_inbox_seen("discord", "c1", &[first.message_id.as_str()])
            .unwrap();
        assert_eq!(store.list_inbox_pending("discord").unwrap().len(), 3);

        let committed = batch(second);
        let id = store
            .commit_inbox_batch(&committed, &[committed.messages[0].message_id.as_str()])
            .unwrap()
            .expect("all consumed messages were pending");
        assert!(id > 0);
        // Re-committing already-consumed messages rolls back cleanly and returns None.
        assert_eq!(
            store
                .commit_inbox_batch(&committed, &[committed.messages[0].message_id.as_str()])
                .unwrap(),
            None
        );
        let mut expected = committed.clone();
        expected.id = id;
        assert_eq!(store.inbox_batch(id).unwrap(), Some(expected));
        assert_eq!(store.inbox_batch(id + 100).unwrap(), None);

        let remaining = store.list_inbox_pending("discord").unwrap();
        assert_eq!(
            remaining
                .iter()
                .map(|message| message.message_id.as_str())
                .collect::<Vec<_>>(),
            vec!["03", "01"]
        );
        assert!(remaining
            .iter()
            .any(|message| message.channel_id == "c1" && message.message_id == "03"));

        store.clear_inbox_pending("discord").unwrap();
        assert!(store.list_inbox_pending("discord").unwrap().is_empty());
        assert_eq!(store.list_inbox_pending("slack").unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn legacy_checkin_table_gains_discord_inbox_defaulting_true() {
        let path = temp_db("legacy-checkin");
        {
            let connection = rusqlite::Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE checkin (
                         id INTEGER PRIMARY KEY CHECK (id = 1),
                         every INTEGER NOT NULL,
                         days TEXT NOT NULL,
                         start_hour INTEGER NOT NULL,
                         end_hour INTEGER NOT NULL
                     ) STRICT;
                     INSERT INTO checkin (id, every, days, start_hour, end_hour)
                     VALUES (1, 3600, 'monday', 9, 18);",
                )
                .unwrap();
        }

        let store = SqliteStorage::open(&path, None).unwrap();
        let migrated = store.checkin().unwrap().unwrap();
        assert!(migrated.discord_inbox);

        let disabled = Checkin {
            discord_inbox: false,
            ..migrated
        };
        store.set_checkin(&disabled).unwrap();
        assert!(!store.checkin().unwrap().unwrap().discord_inbox);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
