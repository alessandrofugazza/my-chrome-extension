import { useState } from 'react'
import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material'
import { restoreWindowSnapshot, saveWindowSnapshot } from '../window-snapshot'

export default function WindowSnapshots() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  async function save() {
    if (busy || !window.confirm('Replace the local Chrome window snapshot? Incognito windows are excluded.')) return
    setBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const result = await saveWindowSnapshot()
      setSuccess(`Saved ${result.windows} windows and ${result.tabs} tabs to ${result.path}.`)
    } catch (err) {
      setError(`Could not save windows: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    if (busy || !window.confirm('Open the saved windows in addition to your current windows?')) return
    setBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const result = await restoreWindowSnapshot()
      const positionInfo = result.repositioned
        ? ` ${result.repositioned} window(s) used default positions because their saved bounds were outside the visible screen.`
        : ''
      const summary = `Restored ${result.windows} windows and ${result.tabs} tabs.${positionInfo}`
      if (result.nameFailures.length) {
        const failures = result.nameFailures.map((failure) => `#${failure.index} "${failure.name}": ${failure.error}`).join('; ')
        setError(`${summary} Could not name these windows; name them manually using Chrome's More tools > Name window: ${failures}`)
      } else {
        setSuccess(summary)
      }
    } catch (err) {
      setError(`Could not restore windows: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Paper elevation={2} sx={{ p: 3, borderRadius: 3 }}>
      <Stack spacing={2}>
        <Box>
          <Typography variant="h6">Chrome windows</Typography>
          <Typography variant="body2" color="text.secondary">
            Save one local snapshot of normal windows, names and tabs. Incognito windows are excluded.
            The file contains your URLs in plaintext. Keep Chrome windows unchanged while saving.
          </Typography>
        </Box>
        {error && <Alert severity="error">{error}</Alert>}
        {success && <Alert severity="success">{success}</Alert>}
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" disabled={busy} onClick={() => void save()}>Save windows</Button>
          <Button variant="outlined" disabled={busy} onClick={() => void restore()}>Restore windows</Button>
        </Stack>
      </Stack>
    </Paper>
  )
}
