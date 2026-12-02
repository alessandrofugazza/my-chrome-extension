import React, { FormEvent, useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Container,
  CssBaseline,
  Divider,
  IconButton,
  InputAdornment,
  List,
  ListItem,
  ListItemText,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import RefreshIcon from '@mui/icons-material/Refresh'
import SearchIcon from '@mui/icons-material/Search'
import LogoutIcon from '@mui/icons-material/Logout'
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep'
import NoteAltIcon from '@mui/icons-material/NoteAlt'
import { supabase } from '../supabase'
import { login, logout } from '../auth'
import { notifyOperation } from '../operation-notification'
import WindowSnapshots from './WindowSnapshots'

type PageNote = {
  id: number
  note: string
  created_at: string
}

type PageWithNotes = {
  id: number
  url: string
  notes: PageNote[]
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [loadingSession, setLoadingSession] = useState(true)

  const [pageNotes, setPageNotes] = useState<PageWithNotes[]>([])
  const [loadingNotes, setLoadingNotes] = useState(false)
  const [notesError, setNotesError] = useState<string | null>(null)
  const [notesSuccess, setNotesSuccess] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')

  function reportNoteSuccess(message: string) {
    setNotesSuccess(message)
    void notifyOperation(message, 'success')
  }

  function reportNoteFailure(action: string, error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unexpected error.'
    const message = `${action}: ${detail}`
    setNotesError(message)
    void notifyOperation(message, 'failure')
  }

  const fetchAllNotes = useCallback(async () => {
    setLoadingNotes(true)
    setNotesError(null)

    try {
      const { data: pagesData, error: pagesErr } = await supabase
        .from('pages')
        .select('id, url, page_notes(id, note, created_at)')
        .order('created_at', { ascending: false, referencedTable: 'page_notes' })

      if (pagesErr) {
        // Fallback: fetch pages and page_notes separately
        const [pagesRes, notesRes] = await Promise.all([
          supabase.from('pages').select('id, url'),
          supabase
            .from('page_notes')
            .select('id, page_id, note, created_at')
            .order('created_at', { ascending: false }),
        ])

        if (pagesRes.error) throw pagesRes.error
        if (notesRes.error) throw notesRes.error

        const pageMap = new Map<number, PageWithNotes>()
        for (const page of pagesRes.data ?? []) {
          pageMap.set(page.id, { id: page.id, url: page.url, notes: [] })
        }

        for (const note of notesRes.data ?? []) {
          const existing = pageMap.get(note.page_id)
          if (existing) {
            existing.notes.push({
              id: note.id,
              note: note.note,
              created_at: note.created_at,
            })
          }
        }

        const result = Array.from(pageMap.values()).filter(
          (p) => p.notes.length > 0,
        )
        setPageNotes(result)
      } else if (pagesData) {
        const result: PageWithNotes[] = pagesData
          .map((p: any) => ({
            id: p.id,
            url: p.url,
            notes: (p.page_notes ?? []).sort(
              (a: PageNote, b: PageNote) =>
                new Date(b.created_at).getTime() -
                new Date(a.created_at).getTime(),
            ),
          }))
          .filter((p) => p.notes.length > 0)

        setPageNotes(result)
      }
    } catch (err) {
      setNotesError(
        err instanceof Error ? err.message : 'Failed to load page notes.',
      )
    } finally {
      setLoadingNotes(false)
    }
  }, [])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoadingSession(false)
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
    })

    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (session) {
      void fetchAllNotes()
    } else {
      setPageNotes([])
    }
  }, [session, fetchAllNotes])

  async function handleLogin(event: FormEvent) {
    event.preventDefault()
    setAuthError('')

    try {
      await login(email, password)
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Login failed')
    }
  }

  async function handleLogout() {
    setAuthError('')

    try {
      await logout()
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Logout failed')
    }
  }

  async function handleDeleteNote(pageId: number, noteId: number) {
    setNotesError(null)
    setNotesSuccess(null)

    try {
      const { error } = await supabase.from('page_notes').delete().eq('id', noteId).select('id').single()
      if (error) throw new Error(error.message)
      setPageNotes((prev) =>
        prev
          .map((page) => page.id === pageId
            ? { ...page, notes: page.notes.filter((n) => n.id !== noteId) }
            : page)
          .filter((page) => page.notes.length > 0),
      )
      reportNoteSuccess('Note deleted.')
    } catch (error) {
      reportNoteFailure('Could not delete note', error)
    }
  }

  async function handleDeleteAllNotesForPage(
    pageId: number,
    pageUrl: string,
    event: React.MouseEvent,
  ) {
    event.stopPropagation()

    if (
      !window.confirm(
        `Are you sure you want to delete all notes for:\n${pageUrl}?`,
      )
    ) {
      return
    }

    setNotesError(null)
    setNotesSuccess(null)
    let notesDeleted = false
    try {
      const { data, error } = await supabase
        .from('page_notes')
        .delete()
        .eq('page_id', pageId)
        .select('id')
      if (error) throw new Error(error.message)
      if (!data.length) throw new Error('No notes were deleted.')
      notesDeleted = true
      setPageNotes((prev) => prev.filter((page) => page.id !== pageId))

      const { error: pageError } = await supabase.from('pages').delete().eq('id', pageId).select('id').single()
      if (pageError) throw new Error(pageError.message)
      reportNoteSuccess('All notes for the page deleted.')
    } catch (error) {
      reportNoteFailure(notesDeleted ? 'Notes deleted, but could not delete the page' : 'Could not delete notes', error)
    }
  }

  function handleOpenUrl(url: string, event: React.MouseEvent) {
    event.stopPropagation()
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  if (loadingSession) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
        <CircularProgress />
      </Box>
    )
  }

  if (!session) {
    return (
      <>
        <CssBaseline />
        <Container maxWidth="sm" sx={{ py: 6 }}>
          <Stack spacing={3}>
            <WindowSnapshots />
            <Paper elevation={3} sx={{ p: 4, borderRadius: 3 }}>
              <Typography variant="h4" component="h1" gutterBottom sx={{ fontWeight: 700 }}>
                Sign in
              </Typography>
              <Typography color="text.secondary" sx={{ mb: 3 }}>
                Sign in to manage your page notes.
              </Typography>

              {authError && (
                <Alert severity="error" sx={{ mb: 3 }}>
                  {authError}
                </Alert>
              )}

              <Box component="form" onSubmit={handleLogin}>
                <Stack spacing={2}>
                  <TextField
                    type="email"
                    label="Email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    fullWidth
                  />
                  <TextField
                    type="password"
                    label="Password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    fullWidth
                  />
                  <Button type="submit" variant="contained" size="large" fullWidth>
                    Log in
                  </Button>
                </Stack>
              </Box>
            </Paper>
          </Stack>
        </Container>
      </>
    )
  }

  const query = searchQuery.trim().toLowerCase()
  const filteredPages = pageNotes
    .map((page) => {
      const pageUrlMatches = page.url.toLowerCase().includes(query)
      const matchingNotes = page.notes.filter(
        (n) => pageUrlMatches || n.note.toLowerCase().includes(query),
      )

      if (matchingNotes.length === 0) return null

      return {
        ...page,
        notes: matchingNotes,
      }
    })
    .filter((p): p is PageWithNotes => p !== null)

  const totalNotes = pageNotes.reduce((sum, p) => sum + p.notes.length, 0)

  return (
    <>
      <CssBaseline />
      <Container maxWidth="md" sx={{ py: 4 }}>
        <Stack spacing={3}>
          <WindowSnapshots />
          {/* Header Card */}
          <Paper elevation={2} sx={{ p: 3, borderRadius: 3 }}>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={2}
              sx={{
                justifyContent: 'space-between',
                alignItems: { xs: 'flex-start', sm: 'center' },
              }}
            >
              <Box>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>
                  Page Notes Manager
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Signed in as <strong>{session.user.email}</strong>
                </Typography>
              </Box>

              <Stack direction="row" spacing={1}>
                <Button
                  variant="outlined"
                  startIcon={<RefreshIcon />}
                  onClick={() => void fetchAllNotes()}
                  disabled={loadingNotes}
                >
                  Refresh
                </Button>
                <Button
                  variant="outlined"
                  color="error"
                  startIcon={<LogoutIcon />}
                  onClick={handleLogout}
                >
                  Log out
                </Button>
              </Stack>
            </Stack>
          </Paper>

          {notesError && <Alert severity="error">{notesError}</Alert>}
          {notesSuccess && <Alert severity="success">{notesSuccess}</Alert>}

          {/* Notes Header & Filter */}
          <Box>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={2}
              sx={{
                mb: 2,
                justifyContent: 'space-between',
                alignItems: { xs: 'stretch', sm: 'center' },
              }}
            >
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <NoteAltIcon color="primary" />
                <Typography variant="h6" sx={{ fontWeight: 600 }}>
                  All Page Notes
                </Typography>
                <Chip
                  label={`${totalNotes} ${totalNotes === 1 ? 'note' : 'notes'} across ${pageNotes.length} ${pageNotes.length === 1 ? 'page' : 'pages'}`}
                  color="primary"
                  variant="outlined"
                  size="small"
                />
              </Stack>

              <TextField
                placeholder="Search URL or note content…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                size="small"
                sx={{ minWidth: 280 }}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon color="action" fontSize="small" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </Stack>

            {loadingNotes ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                <CircularProgress />
              </Box>
            ) : filteredPages.length === 0 ? (
              <Paper variant="outlined" sx={{ p: 4, textAlign: 'center', borderRadius: 2 }}>
                <Typography color="text.secondary">
                  {searchQuery
                    ? 'No notes match your search query.'
                    : 'No notes found for any page yet.'}
                </Typography>
              </Paper>
            ) : (
              <Stack spacing={2}>
                {filteredPages.map((page) => (
                  <Accordion
                    key={page.id}
                    defaultExpanded
                    variant="outlined"
                    sx={{
                      borderRadius: '12px !important',
                      overflow: 'hidden',
                      '&:before': { display: 'none' },
                    }}
                  >
                    <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                      <Stack
                        direction="row"
                        spacing={1}
                        sx={{
                          pr: 1,
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          width: '100%',
                        }}
                      >
                        <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          <Typography
                            variant="subtitle1"
                            sx={{
                              fontWeight: 600,
                              overflowWrap: 'anywhere',
                              wordBreak: 'break-word',
                            }}
                          >
                            {page.url}
                          </Typography>
                        </Box>

                        <Stack
                          direction="row"
                          spacing={1}
                          sx={{ alignItems: 'center', flexShrink: 0 }}
                        >
                          <Chip
                            label={`${page.notes.length} ${page.notes.length === 1 ? 'note' : 'notes'}`}
                            size="small"
                          />

                          <Tooltip title="Open link in new tab">
                            <IconButton
                              size="small"
                              onClick={(e) => handleOpenUrl(page.url, e)}
                            >
                              <OpenInNewIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>

                          <Tooltip title="Delete all notes for this page">
                            <IconButton
                              size="small"
                              color="error"
                              onClick={(e) =>
                                void handleDeleteAllNotesForPage(page.id, page.url, e)
                              }
                            >
                              <DeleteSweepIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Stack>
                      </Stack>
                    </AccordionSummary>

                    <Divider />

                    <AccordionDetails sx={{ p: 2, bg: 'grey.50' }}>
                      <List disablePadding>
                        {page.notes.map((note, index) => (
                          <Paper
                            key={note.id}
                            variant="outlined"
                            sx={{
                              p: 2,
                              mb: index < page.notes.length - 1 ? 1.5 : 0,
                              backgroundColor: '#ffffff',
                              borderRadius: 2,
                            }}
                          >
                            <ListItem
                              disableGutters
                              disablePadding
                              secondaryAction={
                                <Tooltip title="Delete note">
                                  <IconButton
                                    edge="end"
                                    color="error"
                                    onClick={() =>
                                      void handleDeleteNote(page.id, note.id)
                                    }
                                  >
                                    <DeleteOutlinedIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                              }
                            >
                              <ListItemText
                                primary={note.note}
                                secondary={new Date(note.created_at).toLocaleString()}
                                slotProps={{
                                  primary: {
                                    sx: {
                                      whiteSpace: 'pre-wrap',
                                      overflowWrap: 'anywhere',
                                      mb: 0.5,
                                    },
                                  },
                                  secondary: {
                                    variant: 'caption',
                                  },
                                }}
                              />
                            </ListItem>
                          </Paper>
                        ))}
                      </List>
                    </AccordionDetails>
                  </Accordion>
                ))}
              </Stack>
            )}
          </Box>
        </Stack>
      </Container>
    </>
  )
}
