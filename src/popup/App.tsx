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
import { supabase } from '../supabase'
import type { ReadingLocation } from '../reading-location'
import { sendReadingMessage } from '../send-reading-message'

type PageNote = {
  id: number
  note: string
  created_at: string
}

type SavedReadingLocation = ReadingLocation & {
  id: string
  created_at: string
}

function App() {
  const [currentUrl, setCurrentUrl] = useState('')
  const [tabId, setTabId] = useState<number | null>(null)
  const [pageId, setPageId] = useState<number | null>(null)
  const [isRead, setIsRead] = useState(false)
  const [updatingRead, setUpdatingRead] = useState(false)
  const [notes, setNotes] = useState<PageNote[]>([])
  const [locations, setLocations] = useState<SavedReadingLocation[]>([])
  const [newNote, setNewNote] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadNotes = useCallback(async (url: string) => {
    setLoading(true)
    setError(null)

    const [pageResult, locationsResult] = await Promise.all([
      supabase
      .from('pages')
      .select('id, is_read')
      .eq('url', url)
      .maybeSingle(),
      supabase
        .from('reading_locations')
        .select('id, quote, prefix, suffix, created_at')
        .eq('url', url)
        .order('created_at', { ascending: false }),
    ])
    const { data: page, error: pageError } = pageResult

    if (locationsResult.error) {
      setError(`Could not load reading locations: ${locationsResult.error.message}`)
    } else {
      setLocations(locationsResult.data ?? [])
    }

    if (pageError) {
      setError(pageError.message)
      setLoading(false)
      return
    }

    if (!page) {
      setPageId(null)
      setIsRead(false)
      setNotes([])
      setLoading(false)
      return
    }

    setPageId(page.id)
    setIsRead(page.is_read ?? false)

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

  async function getOrCreatePage(url: string): Promise<number | null> {
    if (pageId !== null) {
      return pageId
    }

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      setError('You must sign in from the extension options page.')
      return null
    }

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

    if (pageError) {
      setError(pageError.message)
      return null
    }

    setPageId(data.id)
    return data.id
  }

  async function toggleRead() {
    if (!currentUrl || updatingRead) {
      return
    }

    setUpdatingRead(true)
    setError(null)

    const nextIsRead = !isRead
    const resolvedPageId = await getOrCreatePage(currentUrl)

    if (resolvedPageId === null) {
      setUpdatingRead(false)
      return
    }

    const { error: updateError } = await supabase.from('pages').update({ is_read: nextIsRead }).eq('id', resolvedPageId)

    if (updateError) {
      setError(updateError.message)
    } else {
      setIsRead(nextIsRead)
    }

    setUpdatingRead(false)
  }

  async function addNote(event: FormEvent) {
    event.preventDefault()

    const trimmedNote = newNote.trim()

    if (!trimmedNote || !currentUrl) {
      return
    }

    setSaving(true)
    setError(null)

    const resolvedPageId = await getOrCreatePage(currentUrl)

    if (resolvedPageId === null) {
      setSaving(false)
      return
    }

    const { data, error: insertError } = await supabase
      .from('page_notes')
      .insert({
        page_id: resolvedPageId,
        note: trimmedNote,
      })
      .select('id, note, created_at')
      .single()

    if (insertError) {
      setError(insertError.message)
    } else {
      setNotes((currentNotes) => [data, ...currentNotes])
      setNewNote('')
      void chrome.runtime.sendMessage({ type: 'refresh-badge' })
    }

    setSaving(false)
  }

  async function removeNote(noteId: number) {
    setError(null)

    // Remove immediately, but restore if Supabase rejects the deletion.
    const previousNotes = notes
    setNotes((currentNotes) => currentNotes.filter((item) => item.id !== noteId))

    const { error: deleteError } = await supabase.from('page_notes').delete().eq('id', noteId)

    if (deleteError) {
      setNotes(previousNotes)
      setError(deleteError.message)
    } else {
      void chrome.runtime.sendMessage({ type: 'refresh-badge' })
    }
  }

  async function goToLocation(location: SavedReadingLocation) {
    setError(null)
    try {
      if (tabId === null) throw new Error('Could not find the original tab.')
      const tab = await chrome.tabs.get(tabId)
      if (tab.url !== currentUrl) throw new Error('The tab has navigated to a different page. Reopen the popup.')
      const response = await sendReadingMessage(
        tabId,
        currentUrl,
        { type: 'go-to-reading-location', location },
      )
      if (!response?.ok) throw new Error(response?.error ?? 'Could not find the saved text.')
      window.close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not go to the saved text.')
    }
  }

  async function removeLocation(id: string) {
    setError(null)
    const { error: deleteError } = await supabase.from('reading_locations').delete().eq('id', id)
    if (deleteError) {
      setError(deleteError.message)
    } else {
      setLocations((current) => current.filter((item) => item.id !== id))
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

          {error && <Alert severity="error">{error}</Alert>}

          <Box>
            <Typography variant="h6">Reading locations</Typography>
            {!loading && locations.length === 0 && (
              <Typography color="text.secondary" variant="body2">
                Select text on the page and right-click to save a location.
              </Typography>
            )}
            <List disablePadding>
              {locations.map((location) => (
                <ListItem
                  divider
                  key={location.id}
                  secondaryAction={
                    <IconButton
                      aria-label="Delete reading location"
                      color="error"
                      edge="end"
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
              ))}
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
                    <IconButton
                      aria-label="Delete note"
                      color="error"
                      edge="end"
                      onClick={() => void removeNote(item.id)}
                    >
                      <DeleteOutlinedIcon />
                    </IconButton>
                  }
                >
                  <ListItemText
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
                  />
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
