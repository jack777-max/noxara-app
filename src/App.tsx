import { useEffect, useMemo, useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui'
import { Keypair } from '@solana/web3.js'
import { ROUTE_FEES, splitTotal, type FeeSplit, type LaunchForm, type Route } from './lib/types'
import { deployToken, simulateDeploy } from './lib/deploy'
import { uploadMetadata } from './lib/metadata'
import { redistributeSplit } from './lib/split'

const splitMeta: Array<{ key: keyof FeeSplit; label: string; color: string }> = [
  { key: 'creator', label: 'Creator wallet', color: '#b7ff2a' },
  { key: 'buybackBurn', label: 'Buyback and burn', color: '#ff4ecd' },
  { key: 'holderRewards', label: 'Holder rewards', color: '#2ee6c8' },
  { key: 'treasury', label: 'Treasury', color: '#9d5cff' },
  { key: 'team', label: 'Team split', color: '#ffb020' },
]

function SplitControl({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  return <div className="splitrow">
    <div>
      <label>{label} {value}%</label>
      <input aria-label={`${label} slider`} type="range" min="0" max="100" step="1" value={value} onChange={e => onChange(Number(e.target.value))} />
    </div>
    <input
      aria-label={`${label} percent`}
      type="number"
      min="0"
      max="100"
      step="1"
      value={text}
      onChange={e => {
        setText(e.target.value)
        if (e.target.value !== '') onChange(Number(e.target.value))
      }}
      onBlur={() => setText(String(value))}
    />
  </div>
}

export default function App() {
  const { connection } = useConnection()
  const wallet = useWallet()
  const mintRef = useRef<Keypair | null>(null)
  const searchingRef = useRef(false)
  const [mintAddress, setMintAddress] = useState('')
  const [prefix, setPrefix] = useState('')
  const [suffix, setSuffix] = useState('nox')
  const [checkedCount, setCheckedCount] = useState(0)
  const [searchStatus, setSearchStatus] = useState('Ready. The mint secret stays only in this tab memory.')
  const [status, setStatus] = useState('Connect wallet, set token, choose route, simulate, then deploy.')
  const [busy, setBusy] = useState(false)
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imagePreview, setImagePreview] = useState('')
  const [volume, setVolume] = useState(100000)
  const [form, setForm] = useState<LaunchForm>({
    name: 'Noxara', symbol: 'NOXA', description: 'Launch on Solana. Route creator fees with autopilot.',
    metadataUri: '', website: '', twitter: '', telegram: '', route: 'meteora', initialBuySol: '0',
    split: { creator: 40, buybackBurn: 25, holderRewards: 15, treasury: 10, team: 10 },
    treasuryWallet: '', teamWallet: '',
  })

  const total = splitTotal(form.split)
  const fee = ROUTE_FEES[form.route]
  const creatorFee = volume * fee.creatorPct / 100
  const manifest = useMemo(() => ({
    app: 'Noxara', route: form.route, mint: mintAddress || null,
    token: { name: form.name, symbol: form.symbol.toUpperCase(), description: form.description, metadataUri: form.metadataUri },
    socials: { website: form.website, twitter: form.twitter, telegram: form.telegram },
    initialBuySol: Number(form.initialBuySol || 0),
    routeFees: { traderPct: fee.traderPct, creatorPctOfVolume: fee.creatorPct },
    feeAutopilot: { mode: 'manual split, automatic execution after vault keeper is live', split: form.split, treasuryWallet: form.treasuryWallet || null, teamWallet: form.teamWallet || null },
  }), [form, mintAddress, fee])

  function patch(p: Partial<LaunchForm>) { setForm(prev => ({ ...prev, ...p })) }
  function setSplit(key: keyof FeeSplit, value: number) {
    setForm(prev => ({ ...prev, split: redistributeSplit(prev.split, key, value) }))
  }
  function preset(split: FeeSplit) { patch({ split }) }

  const vanityLength = prefix.trim().length + suffix.trim().length
  const expectedAttempts = vanityLength ? Math.pow(58, vanityLength) : 1
  const difficulty = vanityLength <= 3 ? 'easy' : vanityLength === 4 ? 'medium' : vanityLength === 5 ? 'hard' : 'very hard'

  function findVanity() {
    const wantedPrefix = prefix.trim().toLowerCase()
    const wantedSuffix = suffix.trim().toLowerCase()
    const valid = /^[1-9a-hj-np-z]*$/
    if (!wantedPrefix && !wantedSuffix) { setSearchStatus('Fill prefix, suffix, or both.'); return }
    if (!valid.test(wantedPrefix) || !valid.test(wantedSuffix)) { setSearchStatus('Use base58 letters and numbers only. Characters 0, O, I, and l never appear in Solana addresses.'); return }
    searchingRef.current = true
    let checked = 0
    setCheckedCount(0)
    const started = Date.now()
    setSearchStatus(`Searching prefix "${wantedPrefix || '-'}" and suffix "${wantedSuffix || '-'}" in this browser...`)
    const chunk = () => {
      if (!searchingRef.current) return
      for (let i = 0; i < 2500; i++) {
        checked++
        const kp = Keypair.generate()
        const address = kp.publicKey.toBase58()
        const lower = address.toLowerCase()
        if ((!wantedPrefix || lower.startsWith(wantedPrefix)) && (!wantedSuffix || lower.endsWith(wantedSuffix))) {
          mintRef.current = kp
          setMintAddress(address)
          setCheckedCount(checked)
          searchingRef.current = false
          setSearchStatus(`Found after ${checked.toLocaleString()} addresses in ${((Date.now() - started) / 1000).toFixed(1)} seconds. Secret key is only in tab memory and will co-sign deploy.`)
          return
        }
      }
      setCheckedCount(checked)
      setSearchStatus(`Checked ${checked.toLocaleString()} addresses. Expected about ${Math.round(expectedAttempts).toLocaleString()} attempts for ${vanityLength} vanity characters.`)
      setTimeout(chunk, 0)
    }
    chunk()
  }

  function randomMint() {
    const kp = Keypair.generate()
    mintRef.current = kp
    setMintAddress(kp.publicKey.toBase58())
    setSearchStatus('Random mint ready. Secret key is only in tab memory and will co-sign deploy.')
  }

  async function ensureMetadataUri() {
    if (form.metadataUri.trim()) return form.metadataUri.trim()
    if (!imageFile) throw new Error('Add a metadata URI, or choose an image and deploy the app with PINATA_JWT set on the server.')
    setStatus('Uploading image and metadata through the server endpoint...')
    const uri = await uploadMetadata(form, imageFile)
    patch({ metadataUri: uri })
    return uri
  }

  async function run(simulateOnly: boolean) {
    setBusy(true)
    try {
      if (!wallet.publicKey || !wallet.signTransaction) throw new Error('Connect Phantom, Solflare, or Bitget Wallet first.')
      if (total !== 100) throw new Error(`Fee split must total 100%. Current total is ${total}%.`)
      if (!mintRef.current) randomMint()
      const uri = await ensureMetadataUri()
      const readyForm = { ...form, metadataUri: uri }
      const args = { connection, wallet, form: readyForm, mint: mintRef.current!, onStatus: setStatus }
      const result = simulateOnly ? await simulateDeploy(args) : await deployToken(args)
      setStatus(result)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }

  function downloadManifest() {
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'noxara-launch-manifest.json'; a.click()
    URL.revokeObjectURL(url)
  }

  return <div className="wrap">
    <nav>
      <div className="logo"><img className="mark" src="/logo.webp" alt="Noxara logo" />NOX<span>ARA</span></div>
      <div className="menu"><a href="#launch">Launch</a><a href="#autopilot">Autopilot</a><a href="#fees">Fees</a><a href="#status">Status</a></div>
      <WalletMultiButton />
    </nav>

    <header className="hero">
      <div>
        <div className="pill">Solana launchpad with Fee Autopilot</div>
        <h1>Launch.<br/>Then <span>autopilot.</span></h1>
        <p className="lead">Pick your contract address, launch through Meteora or pump.fun, and decide exactly where creator fees go. All to creator, or split into buyback burn, holder rewards, treasury, and team.</p>
        <div className="actions"><a className="btn" href="#launch">Start launch</a><a className="btn secondary" href="#autopilot">Set fee split</a></div>
      </div>
      <div className="card">
        <div className="kicker">Creator fee per $100k volume</div>
        <div className="big">${creatorFee.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
        <div className="muted">{fee.label}. Trader pays {fee.traderPct}%. Creator gets {fee.creatorPct}% of volume on the curve.</div>
        <div className="bar">{splitMeta.map(item => <div key={item.key} style={{ width: `${form.split[item.key]}%`, background: item.color }} />)}</div>
        <div className="legend">{splitMeta.map(item => <div key={item.key}><span><i className="dot" style={{ background: item.color }} />{item.label}</span><b>{form.split[item.key]}%</b></div>)}</div>
        <p className="muted small">You set the percentages once. Automatic on-chain routing starts only after the Noxara vault and keeper are deployed and tested.</p>
      </div>
    </header>

    <section className="grid3">
      <div className="card"><div className="kicker">Step 1</div><div className="big">Pick CA</div><p className="muted">Grind a vanity mint ending in your browser. The secret never leaves the tab.</p></div>
      <div className="card"><div className="kicker">Step 2</div><div className="big">Choose route</div><p className="muted">Meteora for 2.088% creator fee. pump.fun for 0.3% creator fee and its curve audience.</p></div>
      <div className="card"><div className="kicker">Step 3</div><div className="big">Fee autopilot</div><p className="muted">Manual split by deployer. Buckets can be zero. Creator can take 100%.</p></div>
    </section>

    <section id="launch" className="grid2">
      <div className="card">
        <h2>1. Contract address</h2>
        <p className="muted">Choose a prefix, a suffix, or both together. Try 3 or 4 total characters first.</p>
        <div className="grid2">
          <div><label>Prefix, start of CA</label><input value={prefix} maxLength={6} placeholder="nox" onChange={e => setPrefix(e.target.value)} /></div>
          <div><label>Suffix, end of CA</label><input value={suffix} maxLength={6} placeholder="nox" onChange={e => setSuffix(e.target.value)} /></div>
        </div>
        <div className="result">Difficulty: {difficulty}. Total vanity characters: {vanityLength}. Expected attempts: about {Math.round(expectedAttempts).toLocaleString()}. Checked: {checkedCount.toLocaleString()} addresses.</div>
        <div className="actions">
          <button className="btn" onClick={findVanity}>Find address</button>
          <button className="btn secondary" onClick={() => { searchingRef.current = false; setSearchStatus('Search stopped.') }}>Stop</button>
          <button className="btn secondary" onClick={randomMint}>Random mint</button>
        </div>
        <p className="muted">{searchStatus}</p>
        <div className="result">{mintAddress || 'No mint selected yet'}</div>
      </div>

      <div className="card">
        <h2>2. Token</h2>
        <label>Name</label><input value={form.name} onChange={e => patch({ name: e.target.value })} />
        <label>Ticker</label><input value={form.symbol} maxLength={10} onChange={e => patch({ symbol: e.target.value.toUpperCase() })} />
        <label>Description</label><textarea rows={3} value={form.description} onChange={e => patch({ description: e.target.value })} />
        <label>Image</label><input type="file" accept="image/*" onChange={e => { const f = e.target.files?.[0] || null; setImageFile(f); setImagePreview(f ? URL.createObjectURL(f) : '') }} />
        <label>Metadata URI, optional if image upload is configured</label><input value={form.metadataUri} placeholder="https://.../metadata.json or ipfs://..." onChange={e => patch({ metadataUri: e.target.value })} />
        <div className="grid2">
          <div><label>Website</label><input value={form.website} onChange={e => patch({ website: e.target.value })} /></div>
          <div><label>X / Twitter</label><input value={form.twitter} onChange={e => patch({ twitter: e.target.value })} /></div>
        </div>
        <label>Telegram</label><input value={form.telegram} onChange={e => patch({ telegram: e.target.value })} />
        <label>Initial buy SOL, optional</label><input inputMode="decimal" value={form.initialBuySol} onChange={e => patch({ initialBuySol: e.target.value })} />
      </div>
    </section>

    <section className="card">
      <h2>3. Launch route</h2>
      <div className="routeGrid">
        {(['meteora', 'pump'] as Route[]).map(route => <button key={route} className={`route ${form.route === route ? 'active' : ''}`} onClick={() => patch({ route })}>
          <b>{ROUTE_FEES[route].label}</b>
          <p className="muted">Trader pays {ROUTE_FEES[route].traderPct}%. Creator gets {ROUTE_FEES[route].creatorPct}% of volume on the curve.</p>
        </button>)}
      </div>
    </section>

    <section id="autopilot" className="grid2">
      <div className="card">
        <h2>4. Fee Autopilot split</h2>
        <p className="muted">Deployer chooses manually. Any bucket can be 0%.</p>
        <div className="actions">
          <button className="btn secondary" onClick={() => preset({ creator: 100, buybackBurn: 0, holderRewards: 0, treasury: 0, team: 0 })}>100% creator</button>
          <button className="btn secondary" onClick={() => preset({ creator: 40, buybackBurn: 25, holderRewards: 15, treasury: 10, team: 10 })}>Balanced</button>
          <button className="btn secondary" onClick={() => preset({ creator: 50, buybackBurn: 50, holderRewards: 0, treasury: 0, team: 0 })}>Burn heavy</button>
        </div>
        {splitMeta.map(item => <SplitControl key={item.key} label={item.label} value={form.split[item.key]} onChange={value => setSplit(item.key, value)} />)}
        <p className="muted small">Moving one bucket redistributes the difference across the other buckets, so total stays 100%. Zero is allowed.</p>
        <p className={total === 100 ? 'ok' : 'error'}>Total {total}%</p>
        <label>Treasury wallet, required if treasury above 0</label><input value={form.treasuryWallet} onChange={e => patch({ treasuryWallet: e.target.value })} />
        <label>Team wallet, required if team above 0</label><input value={form.teamWallet} onChange={e => patch({ teamWallet: e.target.value })} />
      </div>

      <div className="card" id="fees">
        <h2>Fee simulator</h2>
        <label>Trading volume USD</label><input type="number" value={volume} onChange={e => setVolume(Number(e.target.value || 0))} />
        <div className="result">
          Meteora creator fee: ${(volume * 0.02088).toLocaleString(undefined, { maximumFractionDigits: 2 })}<br/>
          pump.fun creator fee: ${(volume * 0.003).toLocaleString(undefined, { maximumFractionDigits: 2 })}<br/><br/>
          {splitMeta.map(item => <span key={item.key}>{item.label}: ${(creatorFee * form.split[item.key] / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}<br/></span>)}
        </div>
        <p className="muted small">Curve estimates only. Actual fees depend on route state, graduation, and protocol parameters.</p>
        <div className="row">{imagePreview ? <img className="previewImg" src={imagePreview} alt="Token preview" /> : <div className="previewImg" />}<div><div className="big">{form.name || 'Token name'}</div><div className="purple">${form.symbol || 'TICKER'}</div><p className="muted">{form.description}</p></div></div>
      </div>
    </section>

    <section id="status" className="card">
      <h2>5. Simulate and deploy</h2>
      <p className="muted">Simulation runs before signing. Deploy asks your wallet to sign and the vanity mint co-signs in this tab. No mainnet transaction is sent by simulation.</p>
      <div className="actions">
        <button className="btn secondary" disabled={busy} onClick={() => run(true)}>Simulate deploy</button>
        <button className="btn" disabled={busy} onClick={() => run(false)}>Deploy token</button>
        <button className="btn secondary" onClick={downloadManifest}>Download manifest</button>
      </div>
      <div className="result status">{status}</div>
      <p className="warn small">Honest status: deploy builders are connected to Meteora DBC and pump.fun SDKs. Fee Autopilot split is saved in the manifest and pump.fun fee sharing is wired where supported. Full automatic buyback, burn, and holder reward execution still needs the Noxara vault program and keeper deployed and tested.</p>
    </section>

    <footer className="footer">Noxara. Most memecoins lose value. Never share a mint secret key or wallet seed phrase.</footer>
  </div>
}
