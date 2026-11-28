import { FormEvent, useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  CssBaseline,
  FormControlLabel,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined'
import AddIcon from '@mui/icons-material/Add'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import { supabase } from '../supabase'
import type { ReadingLocation } from '../reading-location'
import { goToReadingMessage } from '../send-reading-message'
import { notifyOperation } from '../operation-notification'
import { formatCompletionDate, localCompletionDate } from '../completion-date'

type PageNote = {
  id: number
  note: string
  created_at: string
}

type SavedReadingLocation = ReadingLocation & {
  id: string
  frame_url: string | null
}

function App() {
  const [currentUrl, setCurrentUrl] = useState('')
  const [tabId, setTabId] = useState<number | null>(null)
  const [pageId, setPageId] = useState<number | null>(null)
  const [isRead, setIsRead] = useState(false)
  const [completedAt, setCompletedAt] = useState<string | null>(null)
  const [updatingRead, setUpdatingRead] = useState(false)
  const [notes, setNotes] = useState<PageNote[]>([])
  const [location, setLocation] = useState<SavedReadingLocation | null>(null)
  const [deletingLocation, setDeletingLocation] = useState(false)
  const [newNote, setNewNote] = useState('')
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null)
  const [editedNote, setEditedNote] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  function reportSuccess(message: string) {
    setSuccess(message)
    void notifyOperation(message, 'success')
  }

  function reportFailure(action: string, error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unexpected error.'
    const message = `${action}: ${detail}`
    setError(message)
    void notifyOperation(message, 'failure')
  }

  const loadNotes = useCallback(async (url: string) => {
    setLoading(true)
    setError(null)

    const [pageResult, locationsResult] = await Promise.all([
      supabase
      .from('pages')
      .select('id, is_read, completed_at')
      .eq('url', url)
      .maybeSingle(),
      supabase
        .from('reading_locations')
        .select('id, quote, prefix, suffix, frame_url')
        .eq('url', url)
        .maybeSingle(),
    ])
    const { data: page, error: pageError } = pageResult

    if (locationsResult.error) {
      setError(`Could not load reading locations: ${locationsResult.error.message}`)
    } else {
      setLocation(locationsResult.data)
    }

    if (pageError) {
      setError(pageError.message)
      setLoading(false)
      return
    }

    if (!page) {
      setPageId(null)
      setIsRead(false)
      setCompletedAt(null)
      setNotes([])
      setLoading(false)
      return
    }

    setPageId(page.id)
    setIsRead(page.is_read ?? false)
    setCompletedAt(page.completed_at ?? null)

    const { data, error: notesError } = await supabase
      .from('page_notes')
      .select('id, note, created_at')
      .eq('page_id', page.id)
      .order('created_at', { ascending: false })

    if (notesError) {
      setError(notesError.message)
    } else {
      setNotes(data ?? [])
    }

    setLoading(false)
  }, [])

  useEffect(() => {
    async function initialise() {
      try {
        if (!chrome?.tabs?.query) {
          throw new Error('This page is not running as an installed Chrome extension popup.')
        }

        const [tab] = await chrome.tabs.query({
          active: true,
          currentWindow: true,
        })

        const url = tab?.url ?? tab?.pendingUrl

        if (!url) {
          throw new Error(
            'Chrome did not provide this tab’s URL. Reload the extension and open it from a normal webpage.',
          )
        }

        if (!url.startsWith('http://') && !url.startsWith('https://')) {
          throw new Error(`Notes are not supported on this page: ${url}`)
        }

        setCurrentUrl(url)
        setTabId(tab?.id ?? null)
        await loadNotes(url)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not read the current tab.')
        setLoading(false)
      }
    }

    void initialise()
  }, [loadNotes])

  async function getOrCreatePage(url: string): Promise<number> {
    if (pageId !== null) {
      return pageId
    }

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError) throw new Error(authError.message)
    if (!user) throw new Error('You must sign in from the extension options page.')

    const { data, error: pageError } = await supabase
      .from('pages')
      .upsert(
        {
          url,
          user_id: user.id,
        },
        {
          onConflict: 'user_id,url',
        },
      )
      .select('id')
      .single()

    if (pageError) throw new Error(pageError.message)

    setPageId(data.id)
    return data.id
  }

  async function toggleRead() {
    if (!currentUrl || updatingRead) {
      return
    }

    setUpdatingRead(true)
    setError(null)
    setSuccess(null)

    const nextIsRead = !isRead
    try {
      const resolvedPageId = await getOrCreatePage(currentUrl)
      const { data: updatedPage, error: updateError } = await supabase.from('pages')
        .update({ is_read: nextIsRead, completed_at: nextIsRead ? localCompletionDate() : null })
        .eq('id', resolvedPageId).select('id, completed_at').single()
      if (updateError) throw new Error(updateError.message)
      setIsRead(nextIsRead)
      setCompletedAt(updatedPage.completed_at ?? null)
      reportSuccess(nextIsRead
        ? updatedPage.completed_at
          ? `Page marked as read on ${formatCompletionDate(updatedPage.completed_at)}.`
          : 'Page marked as read; completion date unavailable.'
        : 'Page marked as unread.')
      void chrome.runtime.sendMessage({ type: 'refresh-badge' }).catch((err) => console.error('Failed to refresh badge:', err))
    } catch (err) {
      reportFailure(nextIsRead ? 'Could not mark page as read' : 'Could not mark page as unread', err)
    } finally {
      setUpdatingRead(false)
    }
  }

  async function addNote(event: FormEvent) {
    event.preventDefault()

    const trimmedNote = newNote.trim()

    if (!trimmedNote || !currentUrl) {
      return
    }

    setSaving(true)
    setError(null)
    setSuccess(null)

    try {
      const resolvedPageId = await getOrCreatePage(currentUrl)
      const { data, error: insertError } = await supabase
        .from('page_notes')
        .insert({
          page_id: resolvedPageId,
          note: trimmedNote,
        })
        .select('id, note, created_at')
        .single()

      if (insertError) throw new Error(insertError.message)
      setNotes((currentNotes) => [data, ...currentNotes])
      setNewNote('')
      reportSuccess('Note added.')
      void chrome.runtime.sendMessage({ type: 'refresh-badge' }).catch((err) => console.error('Failed to refresh badge:', err))
    } catch (err) {
      reportFailure('Could not add note', err)
    } finally {
      setSaving(false)
    }
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault()
    const text = editedNote.trim()
    if (editingNoteId === null || !text || savingEdit) return

    setSavingEdit(true)
    setError(null)
    setSuccess(null)
    try {
      const { data, error: updateError } = await supabase.from('page_notes')
        .update({ note: text }).eq('id', editingNoteId).select('id, note, created_at').single()
      if (updateError) throw new Error(updateError.message)
      setNotes((currentNotes) => currentNotes.map((note) => note.id === editingNoteId ? data : note))
      setEditingNoteId(null)
      reportSuccess('Note updated.')
    } catch (err) {
      reportFailure('Could not update note', err)
    } finally {
      setSavingEdit(false)
    }
  }

  async function removeNote(noteId: number) {
    setError(null)
    setSuccess(null)

    try {
      const { error: deleteError } = await supabase.from('page_notes').delete().eq('id', noteId).select('id').single()
      if (deleteError) throw new Error(deleteError.message)
      setNotes((currentNotes) => currentNotes.filter((item) => item.id !== noteId))
      if (editingNoteId === noteId) setEditingNoteId(null)
      reportSuccess('Note deleted.')
      void chrome.runtime.sendMessage({ type: 'refresh-badge' }).catch((err) => console.error('Failed to refresh badge:', err))
    } catch (err) {
      reportFailure('Could not delete note', err)
    }
  }

  async function goToLocation(location: SavedReadingLocation) {
    setError(null)
    try {
      if (tabId === null) throw new Error('Could not find the original tab.')
      const tab = await chrome.tabs.get(tabId)
      if (tab.url !== currentUrl) throw new Error('The tab has navigated to a different page. Reopen the popup.')
      const response = await goToReadingMessage(
        tabId,
        currentUrl,
        location,
        location.frame_url,
      )
      if (!response?.ok) throw new Error(response?.error ?? 'Could not find the saved text.')
      window.close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not go to the saved text.')
    }
  }

  async function removeLocation(id: string) {
    if (deletingLocation) return
    setDeletingLocation(true)
    setError(null)
    setSuccess(null)
    try {
      const { error: deleteError } = await supabase.from('reading_locations').delete().eq('id', id).select('id').single()
      if (deleteError) throw new Error(deleteError.message)
      setLocation((current) => current?.id === id ? null : current)
      reportSuccess('Reading location deleted.')
    } catch (err) {
      reportFailure('Could not delete reading location', err)
    } finally {
      setDeletingLocation(false)
    }
  }

  return (
    <>
      <CssBaseline />

      <Box sx={{ width: 380, maxHeight: 560, overflow: 'auto', p: 2 }}>
        <Stack spacing={2}>
          <Box>
            <Typography variant="h5" sx={{ fontWeight: 700 }}>
              Page notes
            </Typography>

            <Typography color="text.secondary" noWrap title={currentUrl} variant="body2">
              {currentUrl || 'Reading the current page…'}
            </Typography>
          </Box>

          <FormControlLabel
            control={
              <Checkbox
                checked={isRead}
                disabled={!currentUrl || loading || updatingRead}
                onChange={() => void toggleRead()}
              />
            }
            label="Mark this page as read"
          />

          {isRead && (
            <Typography color="text.secondary" variant="body2">
              {completedAt ? `Completed: ${formatCompletionDate(completedAt)}` : 'Completion date unavailable.'}
            </Typography>
          )}

          {error && <Alert severity="error">{error}</Alert>}
          {success && <Alert severity="success">{success}</Alert>}

          <Box>
            <Typography variant="h6">Reading location</Typography>
            {!loading && !location && (
              <Typography color="text.secondary" variant="body2">
                Select text on the page and right-click to save a location.
              </Typography>
            )}
            <List disablePadding>
              {location && (
                <ListItem
                  divider
                  secondaryAction={
                    <IconButton
                      aria-label="Delete reading location"
                      color="error"
                      disabled={deletingLocation}
                      edge="end"
                      title="Delete reading location"
                      onClick={() => void removeLocation(location.id)}
                    >
                      <DeleteOutlinedIcon />
                    </IconButton>
                  }
                >
                  <Box sx={{ minWidth: 0, width: '100%' }}>
                    <Typography
                      variant="body2"
                      sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}
                    >
                      {location.quote.length > 200 ? `${location.quote.slice(0, 200)}…` : location.quote}
                    </Typography>
                    <Button size="small" onClick={() => void goToLocation(location)}>
                      Go to text
                    </Button>
                  </Box>
                </ListItem>
              )}
            </List>
          </Box>

          <Box component="form" onSubmit={addNote}>
            <Stack spacing={1}>
              <TextField
                autoFocus
                disabled={!currentUrl || saving}
                fullWidth
                label="New note"
                multiline
                minRows={2}
                onChange={(event) => setNewNote(event.target.value)}
                placeholder="Write something about this page…"
                value={newNote}
              />

              <Button
                disabled={!newNote.trim() || !currentUrl || saving}
                startIcon={saving ? <CircularProgress size={16} /> : <AddIcon />}
                type="submit"
                variant="contained"
              >
                Add note
              </Button>
            </Stack>
          </Box>

          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
              <CircularProgress />
            </Box>
          ) : notes.length === 0 ? (
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography color="text.secondary" align="center">
                No notes for this page.
              </Typography>
            </Paper>
          ) : (
            <List disablePadding>
              {notes.map((item) => (
                <ListItem
                  divider
                  key={item.id}
                  secondaryAction={
                    <Stack direction="row">
                      <IconButton
                        aria-label="Edit note"
                        disabled={savingEdit}
                        onClick={() => {
                          setEditingNoteId(item.id)
                          setEditedNote(item.note)
                        }}
                      >
                        <EditOutlinedIcon />
                      </IconButton>
                      <IconButton
                        aria-label="Delete note"
                        color="error"
                        edge="end"
                        disabled={savingEdit}
                        onClick={() => void removeNote(item.id)}
                      >
                        <DeleteOutlinedIcon />
                      </IconButton>
                    </Stack>
                  }
                >
                  {editingNoteId === item.id ? (
                    <Box component="form" onSubmit={saveEdit} sx={{ width: '100%' }}>
                      <TextField
                        aria-label="Edit note"
                        label="Edit note"
                        multiline
                        fullWidth
                        value={editedNote}
                        disabled={savingEdit}
                        onChange={(event) => setEditedNote(event.target.value)}
                      />
                      <Button type="submit" disabled={!editedNote.trim() || savingEdit}>Save</Button>
                      <Button disabled={savingEdit} onClick={() => setEditingNoteId(null)}>Cancel</Button>
                    </Box>
                  ) : <ListItemText
                    primary={item.note}
                    secondary={new Date(item.created_at).toLocaleString()}
                    slotProps={{
                      primary: {
                        sx: {
                          overflowWrap: 'anywhere',
                          whiteSpace: 'pre-wrap',
                        },
                      },
                    }}
                  />}
                </ListItem>
              ))}
            </List>
          )}
        </Stack>
      </Box>
    </>
  )
}

export default App
