import { FormEvent, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../supabase'
import { login, logout } from '../auth'

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
    })

    return () => subscription.unsubscribe()
  }, [])

  async function handleLogin(event: FormEvent) {
    event.preventDefault()
    setError('')

    try {
      await login(email, password)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Login failed')
    }
  }

  async function handleLogout() {
    setError('')

    try {
      await logout()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Logout failed')
    }
  }

  if (loading) return <p>Loading…</p>

  if (session) {
    return (
      <main className="options-panel">
        <h1>Account</h1>
        <p>Signed in as {session.user.email}</p>
        <button onClick={handleLogout}>Log out</button>
        {error && <p>{error}</p>}
      </main>
    )
  }

  return (
    <main className="options-panel">
      <h1>Sign in</h1>
      <form onSubmit={handleLogin} className="auth-form">
        <input
          type="email"
          value={email}
          placeholder="Email"
          onChange={(event) => setEmail(event.target.value)}
          required
        />

        <input
          type="password"
          value={password}
          placeholder="Password"
          onChange={(event) => setPassword(event.target.value)}
          required
        />

        <button type="submit">Log in</button>
        {error && <p>{error}</p>}
      </form>
    </main>
  )
}
