import { useEffect, useMemo, useRef, useState } from 'react'
import { useConnection } from '@solana/wallet-adapter-react'
import { Keypair, PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js'
import { getWallets } from '@wallet-standard/app'
import { ROUTE_FEES, splitTotal, type FeeSplit, type LaunchForm, type Route } from './lib/types'
import { deployToken, parseSolAmount, simulateDeploy } from './lib/deploy'
import {
 checkClaimable, claimCreatorFee, humanizeClaimError, lamportsToSol, loadLaunchRecords,
 saveLaunchRecord, type ClaimRouteChoice, type ClaimableInfo, type LaunchRecord,
} from './lib/claim'
import { uploadMetadata } from './lib/metadata'
import { executeTrade, formatAmountInput, percentAmount, quoteTrade, unitsToDecimal, USDC_MINT, type TradeCurrency, type TradeQuote, type TradeSide } from './lib/trade'
import { redistributeSplit } from './lib/split'
import { signerFromScalar, signerFromSeed, type MintSigner } from './lib/mintSigner'
import { gpuVanitySearch, probeGpu } from './lib/vanityGpu'
import { humanizeRpcError } from './lib/rpc'
import { chartEmbedUrl, coinPath, coinUrl, fetchTokenMarket, fmtUsd, parseCoinPath, type TokenMarket } from './lib/tokenDetail'
import { buildCoinBoard, fetchBoardMarkets, type BoardCoin } from './lib/coinBoard'
import { KNOWN_PLATFORM_COINS, PLATFORM_WALLET, checkPlatformFees, claimAllPlatformFees, mergePlatformCoins, totalClaimable, type PlatformFeeRow } from './lib/platform'

const BOARD_SEED: Array<Omit<BoardCoin,'market'>> = [
 {mint:'6d6dJ8u55HYT4JZHPD4rtLixRUZ7J6zGfiV4EX5zpump',name:'Post-Quantum SVM',symbol:'SOLJR',route:'pump',wallet:'BVoJN1meL3HxGskmGJwYBXFcfNZc64D27C6y1mm5W1og',deployedAt:null},
 {mint:'VWYUy3tk4v5danbHP22bZ31FYcdDTqGasRpvwDqZboT',name:'Outbot',symbol:'BOT',route:'meteora',wallet:'FY5XWfrjbb7kZUcmyJ9iXSAqCgi83i8yXuvPGtBtCUwn',deployedAt:null},
 {mint:'D1BQbTT6aP3pYuePrFbZNautzyDeNSnPrb8s3hGHmFee',name:'Fee Market',symbol:'FEE',route:'pump',wallet:'',deployedAt:null},
]

type Section = 'swap'|'coins'|'search'|'launch'|'lock'|'creator'|'fees'|'portfolio'|'platform'|'noxa'|'token'
const menu: Array<{id:Section|'x';label:string;icon:string;group:string}> = [
 {id:'swap',label:'Swap',icon:'⇄',group:'Market'},{id:'coins',label:'Coins',icon:'◎',group:'Market'},{id:'search',label:'Search',icon:'⌕',group:'Market'},
 {id:'launch',label:'Launch',icon:'▲',group:'Create'},{id:'lock',label:'Lock',icon:'⬢',group:'Create'},{id:'creator',label:'Creator',icon:'✦',group:'Create'},{id:'fees',label:'Fees',icon:'%',group:'Create'},
 {id:'portfolio',label:'Portfolio',icon:'▦',group:'Account'},{id:'platform',label:'Platform',icon:'%',group:'Account'},{id:'noxa',label:'$NOXA',icon:'N',group:'Account'},{id:'x',label:'X',icon:'𝕏',group:'Account'},
]
const splitMeta: Array<{key:keyof FeeSplit;label:string;color:string}> = [
 {key:'creator',label:'Creator wallet',color:'#b7ff2a'},{key:'buybackBurn',label:'Buyback and burn',color:'#ff4ecd'},
 {key:'holderRewards',label:'Holder rewards',color:'#2ee6c8'},{key:'treasury',label:'Treasury',color:'#9d5cff'},{key:'team',label:'Team',color:'#ffb020'},
]
type WalletDef={name:string;logo:string;paths:string[][]}
const walletDefs:WalletDef[]=[
 ['Phantom','phantom',[['phantom','solana'],['solana']]],['Solflare','solflare',[['solflare']]],['Bitget Wallet','bitget',[['bitkeep','solana'],['bitget','solana']]],
 ['TokenPocket','tokenpocket',[['tokenpocket','solana'],['tp','solana']]],['Ave.ai','ave',[['ave','solana'],['aveai','solana']]],['Backpack','backpack',[['backpack']]],
 ['OKX Wallet','okx',[['okxwallet','solana']]],['Trust Wallet','trust',[['trustwallet','solana']]],['Coinbase Wallet','coinbase',[['coinbaseSolana']]],
 ['MetaMask','metamask',[['metamask','solana'],['ethereum','solana']]],['Exodus','exodus',[['exodus','solana']]],['Brave Wallet','brave',[['braveSolana']]],['Glow','glow',[['glowSolana']]],
 ['Nightly','nightly',[['nightly','solana']]],['Coin98','coin98',[['coin98','sol']]],['SafePal','safepal',[['safepal','solana']]],['Binance Wallet','binance',[['binancew3w','solana']]],
 ['Bybit Wallet','bybit',[['bybit','solana']]],['Gate Wallet','gate',[['gatewallet','solana']]],['Zerion','zerion',[['zerion','solana']]],['Salmon','salmon',[['salmon','solana']]],['MathWallet','mathwallet',[['solana']]],
].map(([name,logo,paths])=>({name:name as string,logo:`/wallets/${logo}.png`,paths:paths as string[][]}))

function getPath(obj:any,path:string[]){return path.reduce((a,k)=>a?.[k],obj)}
function injected(def:WalletDef){
 const w=window as any
 for(const p of def.paths){const v=getPath(w,p); if(v&&(v.connect||v.request||v.isPhantom||v.isSolflare||v.isBackpack)) {
   if(def.name==='Phantom'&&!(v.isPhantom||w.phantom?.solana)) continue
   if(def.name==='MetaMask'&&!(v.isMetaMask&&(v.solana||v.isSolana))) continue
   if(def.name==='MathWallet'&&!w.mathwallet) continue
   return v
 }}
 return null
}
function short(a:string){return a?`${a.slice(0,4)}…${a.slice(-4)}`:''}

function SplitControl({label,value,onChange}:{label:string;value:number;onChange:(v:number)=>void}){
 const [text,setText]=useState(String(value)); useEffect(()=>setText(String(value)),[value])
 return <div className="splitrow"><div><label>{label} {value}%</label><input aria-label={`${label} slider`} type="range" min="0" max="100" value={value} onChange={e=>onChange(Number(e.target.value))}/></div>
 <input aria-label={`${label} percent`} type="number" min="0" max="100" value={text} onChange={e=>{setText(e.target.value); if(e.target.value!=='')onChange(Number(e.target.value))}} onBlur={()=>setText(String(value))}/></div>
}

export default function App(){
 const {connection}=useConnection()
 const mintRef=useRef<MintSigner|null>(null); const workersRef=useRef<Worker[]>([]); const gpuStopRef=useRef(false); const sectionRef=useRef<Section>('launch')
 const [section,setSection]=useState<Section>('launch'); const [drawer,setDrawer]=useState(false); const [walletOpen,setWalletOpen]=useState(false); const [profileOpen,setProfileOpen]=useState(false)
 const [walletQuery,setWalletQuery]=useState(''); const [detectedTick,setDetectedTick]=useState(0)
 const [address,setAddress]=useState(''); const [walletName,setWalletName]=useState(''); const [balance,setBalance]=useState<number|null>(null); const [walletMsg,setWalletMsg]=useState('')
 const providerRef=useRef<any>(null); const standardRef=useRef<any>(null)
 const [mintAddress,setMintAddress]=useState(''); const [prefix,setPrefix]=useState(''); const [suffix,setSuffix]=useState(''); const [checked,setChecked]=useState(0); const [searching,setSearching]=useState(false); const [speed,setSpeed]=useState(0)
 const [searchStatus,setSearchStatus]=useState('Ready. Mint secret stays only in this tab memory.')
 const [engine,setEngine]=useState('GPU probing (WebGPU)...')
 const [status,setStatus]=useState('Connect wallet, set token, choose route, simulate, then deploy.'); const [busy,setBusy]=useState(false)
 const [imageFile,setImageFile]=useState<File|null>(null); const [imagePreview,setImagePreview]=useState(''); const [bannerFile,setBannerFile]=useState<File|null>(null); const [bannerPreview,setBannerPreview]=useState(''); const [launchStep,setLaunchStep]=useState(1); const [pair,setPair]=useState('SOL'); const [copied,setCopied]=useState(false); const [volume,setVolume]=useState(100000)
 const [coinQuery,setCoinQuery]=useState(''); const [coins,setCoins]=useState<any[]>([]); const [coinMsg,setCoinMsg]=useState('Search live Solana pairs by name, ticker, or contract address.')
 const [boardMarkets,setBoardMarkets]=useState<Map<string,TokenMarket>>(new Map()); const [boardMsg,setBoardMsg]=useState('')
 const [tradeMint,setTradeMint]=useState(''); const [tradeSide,setTradeSide]=useState<TradeSide>('buy'); const [tradeCurrency,setTradeCurrency]=useState<TradeCurrency>('SOL'); const [usdcBalance,setUsdcBalance]=useState<number|null>(null); const [holding,setHolding]=useState<number|null>(null); const [tradeAmount,setTradeAmount]=useState('0.1'); const [tradeSlippage,setTradeSlippage]=useState('1'); const [tradeQuote,setTradeQuote]=useState<TradeQuote|null>(null); const [tradeBusy,setTradeBusy]=useState(false); const [quoteBusy,setQuoteBusy]=useState(false); const [quoteTick,setQuoteTick]=useState(0); const quoteSeqRef=useRef(0); const [tradeMsg,setTradeMsg]=useState('');
 const [swapMarket,setSwapMarket]=useState<TokenMarket|null>(null); const [swapMarketMsg,setSwapMarketMsg]=useState('')
 const [detailMint,setDetailMint]=useState(''); const [detailMeta,setDetailMeta]=useState<{name:string;symbol:string;route:Route|'auto';wallet:string;image:string}>({name:'',symbol:'',route:'auto',wallet:'',image:''}); const [market,setMarket]=useState<TokenMarket|null>(null); const [marketMsg,setMarketMsg]=useState(''); const [detailCopied,setDetailCopied]=useState(false); const [linkCopied,setLinkCopied]=useState(false)
 const [lockAmount,setLockAmount]=useState('10'); const [lockDays,setLockDays]=useState('180'); const [scrollPct,setScrollPct]=useState(0)
 const [launches,setLaunches]=useState<LaunchRecord[]>(()=>{try{return loadLaunchRecords(localStorage)}catch{return[]}})
 const [claimMint,setClaimMint]=useState(''); const [claimRoute,setClaimRoute]=useState<ClaimRouteChoice>('auto')
 const [claimInfo,setClaimInfo]=useState<ClaimableInfo|null>(null); const [claimBusy,setClaimBusy]=useState(false)
 const [claimMsg,setClaimMsg]=useState('Paste your token CA, then tap Check claimable. Noxara reads the waiting creator fee on chain before any claim.')
 const [platformRows,setPlatformRows]=useState<PlatformFeeRow[]|null>(null); const [platformBusy,setPlatformBusy]=useState(false); const [platformMsg,setPlatformMsg]=useState(''); const [platformGas,setPlatformGas]=useState<number|null>(null); const [solUsd,setSolUsd]=useState<number|null>(null)
 const [form,setForm]=useState<LaunchForm>({name:'',symbol:'',description:'',metadataUri:'',website:'',twitter:'',telegram:'',route:'meteora',initialBuySol:'0',split:{creator:40,buybackBurn:25,holderRewards:15,treasury:10,team:10},treasuryWallet:'',teamWallet:''})
 const total=splitTotal(form.split); const fee=ROUTE_FEES[form.route]; const creatorFee=volume*fee.creatorPct/100
 const platformFee=form.route==='meteora'?volume*0.00312:0
 const manifest=useMemo(()=>({app:'Noxara',domain:'noxasol.fun',route:form.route,mint:mintAddress||null,creatorWallet:address||null,token:{name:form.name,symbol:form.symbol.toUpperCase(),description:form.description,metadataUri:form.metadataUri},socials:{website:form.website,twitter:form.twitter,telegram:form.telegram},initialBuySol:parseSolAmount(form.initialBuySol)||0,routeFees:{traderPct:fee.traderPct,creatorPctOfVolume:fee.creatorPct,platformPctOfVolume:form.route==='meteora'?0.312:0},feeAutopilot:{mode:'manual split, automatic execution after vault keeper is live',split:form.split,treasuryWallet:form.treasuryWallet||null,teamWallet:form.teamWallet||null}}),[form,mintAddress,fee,address])
 useEffect(()=>{if(section!=='token'||!detailMint)return;let live=true;setMarket(null);setMarketMsg('Reading market data...');fetchTokenMarket(detailMint).then(m=>{if(!live)return;setMarket(m);setMarketMsg(m?'':'Pair is not indexed on DexScreener yet. Chart is being prepared, swap and claim below still work on chain.')}).catch(()=>{if(live)setMarketMsg('Market data could not be read right now. Swap and claim below still work on chain.')});return()=>{live=false}},[section,detailMint])

 useEffect(()=>{
   const fromUrl=()=>{
     const mint=parseCoinPath(location.pathname)
     if(mint){try{new PublicKey(mint);openToken(mint,{},false);return}catch{/* fall through */}}
     if(location.pathname.startsWith('/coin/')){setSection('coins');setCoinMsg('That coin link is not a valid Solana contract address. Search by name, ticker, or contract address.')}
     else if(sectionRef.current==='token')setSection('launch')
   }
   fromUrl(); addEventListener('popstate',fromUrl); return ()=>removeEventListener('popstate',fromUrl)
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[])

 useEffect(()=>{
   if(section!=='swap'){return}
   const mint=tradeMint.trim()
   if(!mint){setSwapMarket(null);setSwapMarketMsg('');return}
   try{new PublicKey(mint)}catch{setSwapMarket(null);setSwapMarketMsg('');return}
   let live=true; setSwapMarketMsg('Reading chart...')
   const timer=setTimeout(()=>{
     fetchTokenMarket(mint).then(m=>{if(!live)return;setSwapMarket(m);setSwapMarketMsg(m?'':'Pair is not indexed on DexScreener yet, chart is being prepared. Swap below still reads the curve on chain.')})
       .catch(()=>{if(live){setSwapMarket(null);setSwapMarketMsg('Chart could not be read right now. Swap below still works on chain.')}})
   },500)
   return ()=>{live=false;clearTimeout(timer)}
 },[section,tradeMint])

 const boardCoins:BoardCoin[]=useMemo(()=>{
   const byMint=new Map<string,Omit<BoardCoin,'market'>>()
   for(const s of BOARD_SEED)byMint.set(s.mint,s)
   for(const r of launches)byMint.set(r.mint,{mint:r.mint,name:r.name||'Token',symbol:r.symbol,route:r.route,wallet:r.wallet,deployedAt:r.deployedAt})
   return [...byMint.values()].map(c=>({...c,market:boardMarkets.get(c.mint)??null}))
 },[launches,boardMarkets])
 const board=useMemo(()=>buildCoinBoard(boardCoins),[boardCoins])
 useEffect(()=>{
   if(section!=='coins')return
   let live=true; setBoardMsg('Reading live market data from DexScreener...')
   fetchBoardMarkets(boardCoins.map(c=>c.mint))
     .then(m=>{if(!live)return;setBoardMarkets(m);setBoardMsg('')})
     .catch(()=>{if(live)setBoardMsg('Live market data could not be read right now. Coins below still open, numbers fill in when DexScreener answers.')})
   return ()=>{live=false}
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[section,launches])

 const platformCoins=useMemo(()=>mergePlatformCoins(KNOWN_PLATFORM_COINS,launches),[launches])
 async function loadPlatform(){setPlatformBusy(true);setPlatformMsg('Reading platform fee on every Noxara coin on chain...');try{const [rows,gas]=await Promise.all([checkPlatformFees(connection,platformCoins),connection.getBalance(new PublicKey(PLATFORM_WALLET)).catch(()=>null)]);setPlatformRows(rows);setPlatformGas(gas);setPlatformMsg('')}catch(e){setPlatformMsg(humanizeClaimError(e))}finally{setPlatformBusy(false)}}
 useEffect(()=>{if(section!=='platform')return;loadPlatform();fetch('https://api.dexscreener.com/latest/dex/tokens/So11111111111111111111111111111111111111112').then(r=>r.json()).then(j=>{const pair=(j.pairs||[]).find((x:any)=>x.chainId==='solana'&&x.priceUsd);if(pair)setSolUsd(Number(pair.priceUsd))}).catch(()=>{})},[section,launches])
 async function runPlatformClaim(){if(address!==PLATFORM_WALLET){setPlatformMsg(`Connect the platform wallet ${PLATFORM_WALLET} to claim. Other wallets only see the public total.`);setWalletOpen(true);return}setPlatformBusy(true);try{const results=await claimAllPlatformFees({connection,wallet:walletShim,coins:platformCoins,onStatus:setPlatformMsg});setPlatformMsg(results.map(r=>`Claimed ${lamportsToSol(r.lamports)} SOL from ${r.coin.name} $${r.coin.symbol}\nSignature: ${r.signature}`).join('\n'));await loadPlatform()}catch(e){setPlatformMsg(humanizeClaimError(e))}finally{setPlatformBusy(false)}}
 useEffect(()=>{probeGpu().then(r=>setEngine(r.available?`GPU ready (${r.label})`:`CPU fallback, ${r.label}`)).catch(()=>setEngine('CPU fallback, GPU probe failed'))},[])
 useEffect(()=>{const t=setInterval(()=>setDetectedTick(x=>x+1),1500); const onScroll=()=>{const h=document.documentElement; setScrollPct(h.scrollTop/Math.max(1,h.scrollHeight-h.clientHeight))}; addEventListener('scroll',onScroll,{passive:true}); onScroll(); return ()=>{clearInterval(t);removeEventListener('scroll',onScroll)}},[])
 useEffect(()=>{if(!address){setBalance(null);setUsdcBalance(null);return} const owner=new PublicKey(address); connection.getBalance(owner).then(v=>setBalance(v/1e9)).catch(()=>setBalance(null)); connection.getParsedTokenAccountsByOwner(owner,{mint:USDC_MINT}).then(r=>setUsdcBalance(r.value.reduce((a,x)=>a+(x.account.data.parsed.info.tokenAmount.uiAmount||0),0))).catch(()=>setUsdcBalance(null))},[address,connection,quoteTick])
 useEffect(()=>{if(!address||!tradeMint.trim()){setHolding(null);return} let mint:PublicKey; try{mint=new PublicKey(tradeMint.trim())}catch{setHolding(null);return} connection.getParsedTokenAccountsByOwner(new PublicKey(address),{mint}).then(r=>setHolding(r.value.reduce((a,x)=>a+(x.account.data.parsed.info.tokenAmount.uiAmount||0),0))).catch(()=>setHolding(null))},[address,tradeMint,connection,quoteTick])
 useEffect(()=>{
   if(section!=='swap'&&section!=='token')return
   const mint=tradeMint.trim(); const amount=parseSolAmount(tradeAmount); const slippage=parseSolAmount(tradeSlippage)
   let valid=!!mint&&tradeSlippage.trim()!==''&&Number.isFinite(amount)&&amount>0&&Number.isFinite(slippage)&&slippage>=0&&slippage<=50
   if(valid){try{new PublicKey(mint)}catch{valid=false}}
   const seq=++quoteSeqRef.current
   if(!valid){setTradeQuote(null);setQuoteBusy(false);return}
   setQuoteBusy(true)
   const timer=setTimeout(()=>{
     quoteTrade(connection,mint,tradeSide,tradeAmount,slippage,tradeCurrency)
       .then(q=>{if(quoteSeqRef.current!==seq)return;setTradeQuote(q);setTradeMsg('')})
       .catch(e=>{if(quoteSeqRef.current!==seq)return;setTradeQuote(null);setTradeMsg(humanizeRpcError(e))})
       .finally(()=>{if(quoteSeqRef.current===seq)setQuoteBusy(false)})
   },450)
   return ()=>clearTimeout(timer)
 },[section,connection,tradeMint,tradeSide,tradeCurrency,tradeAmount,tradeSlippage,quoteTick])

 const standardWallets=useMemo(()=>{try{return getWallets().get().filter((w:any)=>w.chains?.some((c:string)=>c.startsWith('solana')))}catch{return[]}},[detectedTick])
 const walletRows=useMemo(()=>{
   const rows=walletDefs.map(def=>{const prov=injected(def); const std=standardWallets.find((w:any)=>w.name.toLowerCase().includes(def.name.split(' ')[0].toLowerCase())); return {...def,prov,std,detected:!!prov||!!std}})
   const extra=standardWallets.filter((w:any)=>!rows.some(r=>r.std===w)).map((w:any)=>({name:w.name,logo:w.icon,paths:[],prov:null,std:w,detected:true}))
   return [...rows,...extra].filter(r=>r.name.toLowerCase().includes(walletQuery.toLowerCase())).sort((a,b)=>Number(b.detected)-Number(a.detected))
 },[walletQuery,standardWallets,detectedTick])

 function go(id:Section){sectionRef.current=id;setSection(id);setDrawer(false);if(location.pathname!=='/')history.pushState(null,'','/');scrollTo({top:0,behavior:'smooth'})}
 function openToken(mint:string,meta:Partial<typeof detailMeta>={},push=true){setDetailMint(mint);setDetailMeta({name:meta.name||'',symbol:meta.symbol||'',route:meta.route||'auto',wallet:meta.wallet||'',image:meta.image||''});setTradeMint(mint);setTradeQuote(null);setClaimMint(mint);setClaimRoute(meta.route&&meta.route!=='auto'?meta.route:'auto');setClaimInfo(null);sectionRef.current='token';setSection('token');setDrawer(false);if(push&&location.pathname!==coinPath(mint))history.pushState(null,'',coinPath(mint));scrollTo({top:0})}
 function patch(p:Partial<LaunchForm>){setForm(prev=>({...prev,...p}))}
 function setSplit(key:keyof FeeSplit,value:number){setForm(prev=>({...prev,split:redistributeSplit(prev.split,key,value)}))}

 async function connectWallet(row:any){
  setWalletMsg(`Connecting ${row.name}...`)
  try{
   let pub=''
   if(row.prov){
     providerRef.current=row.prov; standardRef.current=null
     const res=row.prov.connect?await row.prov.connect():await row.prov.request({method:'connect'})
     pub=(res?.publicKey||row.prov.publicKey)?.toString()||''
   }else if(row.std){
     standardRef.current=row.std; providerRef.current=null
     const feature=row.std.features['standard:connect']; const res=await feature.connect(); pub=res.accounts?.[0]?.address||''
   }else{
     setWalletMsg(`${row.name} is not detected here. Open noxasol.fun inside the ${row.name} app browser, or install its extension, then tap Connect again. The wallet you open with will appear first with a Detected label.`); return
   }
   if(!pub)throw new Error('Wallet did not return a Solana address.')
   try{new PublicKey(pub)}catch{throw new Error(`${row.name} returned a non Solana address. Open noxasol.fun inside a Solana wallet app, then connect again.`)}
   setAddress(pub); setWalletName(row.name); setWalletOpen(false); setWalletMsg('')
  }catch(e){setWalletMsg(e instanceof Error?e.message:String(e))}
 }
 async function disconnect(){
   try{await providerRef.current?.disconnect?.()}catch{}
   providerRef.current=null;standardRef.current=null;setAddress('');setWalletName('');setProfileOpen(false)
 }
 const walletShim=useMemo(()=>({
   publicKey:address?new PublicKey(address):null, connected:!!address, connecting:false, disconnecting:false, wallet:null, wallets:[], select:()=>{}, connect:async()=>{}, disconnect,
   sendTransaction:async()=>{throw new Error('Use deploy flow')}, signMessage:undefined, signIn:undefined,
   signTransaction:async(tx:any)=>{
     if(providerRef.current?.signTransaction)return providerRef.current.signTransaction(tx)
     if(standardRef.current){
       const f=standardRef.current.features['solana:signTransaction']; if(!f)throw new Error('This wallet does not expose Solana transaction signing here.')
       const account=standardRef.current.accounts?.[0]; const serialized=tx.serialize({requireAllSignatures:false,verifySignatures:false})
       const [out]=await f.signTransaction({account,transaction:serialized,chain:'solana:mainnet'})
       try{return VersionedTransaction.deserialize(out.signedTransaction)}catch{return Transaction.from(out.signedTransaction)}
     }
     throw new Error('Connect a wallet that can sign Solana transactions.')
   },
   signAllTransactions:async(txs:any[])=>{const out=[];for(const tx of txs)out.push(await walletShim.signTransaction(tx));return out},
 }) as any,[address])

 const vanityLength=prefix.trim().length+suffix.trim().length
 const variantCount=[...prefix.trim(),...suffix.trim()].reduce((a,ch)=>a*(/[a-z]/i.test(ch)?2:1),1)
 const expected=vanityLength?Math.pow(58,vanityLength)/variantCount:1
 const difficulty=vanityLength<=3?'easy':'medium'
 const etaSeconds=speed>0?expected/speed:null
 function fmtEta(sec:number|null){if(sec===null)return 'measuring speed...';if(sec<2)return 'about a second';if(sec<90)return `about ${Math.round(sec)} seconds`;if(sec<5400)return `about ${Math.round(sec/60)} minutes`;return `about ${(sec/3600).toFixed(1)} hours`}
 function stopWorkers(){workersRef.current.forEach(w=>w.terminate());workersRef.current=[]}
 function stopSearch(){gpuStopRef.current=true;stopWorkers();setSearching(false);setSpeed(0);setSearchStatus(`Search stopped after ${checked.toLocaleString()} addresses checked.`)}
 async function findVanity(){
  const p=prefix.trim().toLowerCase(),suf=suffix.trim().toLowerCase(),valid=/^[1-9a-km-z]*$/
  if(p.length+suf.length>4){setSearchStatus('Vanity is capped at 4 characters total, prefix plus suffix, so phones do not lag or close the app. Example suffix: burn.');return}
  if(!p&&!suf){setSearchStatus('Fill prefix, suffix, or both. Example suffix: burn.');return}
  if(!valid.test(p)||!valid.test(suf)){setSearchStatus('Use base58 only. Characters 0, O, I, and l never appear in Solana addresses.');return}
  stopWorkers(); gpuStopRef.current=false
  if(!p&&suf){
   setChecked(0);setSpeed(0);setSearching(true);setEngine('GPU (WebGPU), probing...')
   setSearchStatus('Starting GPU search. Matching ignores case, so the found address may show any capitalisation.')
   try{
    const outcome=await gpuVanitySearch(suf,(c,sp)=>{setChecked(c);setSpeed(sp);setEngine('GPU running (WebGPU)')},()=>gpuStopRef.current)
    if(outcome.kind==='found'){
     const gpuResult=outcome.result
     setSearching(false);setEngine(`GPU (WebGPU, ${outcome.adapterLabel})`)
     mintRef.current=signerFromScalar(gpuResult.address,gpuResult.scalar,gpuResult.noncePrefix)
     setMintAddress(gpuResult.address);setChecked(gpuResult.checked);setSpeed(gpuResult.speed)
     setSearchStatus(`Found with GPU after ${gpuResult.checked.toLocaleString()} addresses at ${gpuResult.speed.toLocaleString()} addresses/sec. Mint secret is only in this tab memory and will co-sign deploy. Use it in Launch below.`)
     return
    }
    if(outcome.kind==='stopped'||gpuStopRef.current){setSearching(false);return}
    startCpuSearch(p,suf,outcome.reason)
    return
   }catch(e:any){
    if(gpuStopRef.current){setSearching(false);return}
    startCpuSearch(p,suf,`GPU search failed: ${e?.message||e}`)
    return
   }
  }
  startCpuSearch(p,suf,'GPU path is suffix only, prefix search uses CPU')
 }
 function startCpuSearch(p:string,suf:string,reason:string){
  const workerCount=Math.max(1,Math.min(4,navigator.hardwareConcurrency||4))
  const started=Date.now(); const perWorker=new Array(workerCount).fill(0)
  setChecked(0);setSpeed(0);setSearching(true);setEngine(`CPU fallback (${workerCount} workers), ${reason}`)
  setSearchStatus(`Searching on CPU with ${workerCount} workers in parallel because ${reason}. Matching ignores case, so the found address may show any capitalisation.`)
  for(let i=0;i<workerCount;i++){
   const worker=new Worker(new URL('./lib/vanity.worker.ts',import.meta.url),{type:'module'})
   workersRef.current.push(worker)
   worker.onmessage=(e)=>{
    const msg=e.data
    if(msg.type==='progress'){
     perWorker[i]=msg.checked
     const total=perWorker.reduce((a,b)=>a+b,0)
     setChecked(total)
     setSpeed(Math.round(total/Math.max(0.001,(Date.now()-started)/1000)))
    }else if(msg.type==='found'){
     perWorker[i]=msg.checked
     const total=perWorker.reduce((a,b)=>a+b,0)
     stopWorkers();setSearching(false)
     mintRef.current=signerFromScalar(msg.address,new Uint8Array(msg.scalar),new Uint8Array(msg.noncePrefix))
     setMintAddress(msg.address);setChecked(total)
     setSpeed(Math.round(total/Math.max(0.001,(Date.now()-started)/1000)))
     setSearchStatus(`Found on CPU in ${((Date.now()-started)/1000).toFixed(1)} seconds after ${total.toLocaleString()} addresses. Mint secret is only in this tab memory and will co-sign deploy. Use it in Launch below.`)
    }
   }
   worker.onerror=()=>{stopWorkers();setSearching(false);setSearchStatus('Search worker failed in this browser. Try Random mint, or a shorter pattern.')}
   worker.postMessage({prefix:p,suffix:suf})
  }
 }
 function randomMint(){const kp=Keypair.generate();mintRef.current=signerFromSeed(kp.publicKey.toBase58(),kp.secretKey.slice(0,32));setMintAddress(kp.publicKey.toBase58());setSearchStatus('Random mint ready. Secret key is only in tab memory and will co-sign deploy.')}
 async function ensureMetadataUri(){
   // A chosen logo always uploads fresh, so editing name, ticker, logo, or
   // banner after a simulate can never deploy stale metadata.
   if(imageFile){setStatus('Uploading image and metadata...');const uri=await uploadMetadata(form,imageFile,bannerFile);patch({metadataUri:uri});return uri}
   if(form.metadataUri.trim())return form.metadataUri.trim()
   throw new Error('Choose a logo image first, or paste a metadata URI in Advanced.')
 }
 function recordLaunch(){const record:LaunchRecord={mint:mintRef.current!.publicKey.toBase58(),route:form.route,name:form.name.trim(),symbol:form.symbol.trim().toUpperCase(),wallet:address,deployedAt:Date.now()};try{setLaunches(saveLaunchRecord(localStorage,record))}catch{setLaunches(prev=>[record,...prev.filter(r=>r.mint!==record.mint)])}return record}
 async function run(simulateOnly:boolean){setBusy(true);try{if(!address)throw new Error('Connect wallet first.');if(total!==100)throw new Error(`Fee split must total 100%. Current total is ${total}%.`);if(!mintRef.current)randomMint();const uri=await ensureMetadataUri();const args={connection,wallet:walletShim,form:{...form,metadataUri:uri},mint:mintRef.current!,onStatus:setStatus,onStepConfirmed:(label:string)=>{if(/create token|create pool/.test(label))recordLaunch()}};if(simulateOnly){setStatus(await simulateDeploy(args))}else{const result=await deployToken(args);const record=recordLaunch();setClaimMint(record.mint);setClaimRoute(record.route);setClaimInfo(null);setClaimMsg('Launch saved in this browser. Open Creator earnings, tap Check claimable, then Claim fee when creator fee is waiting.');setStatus(`${result}\nSaved to Creator earnings in this browser for fee claiming.\nExplorer: https://solscan.io/token/${record.mint}`);const img=imagePreview;mintRef.current=null;setMintAddress('');openToken(record.mint,{name:record.name,symbol:record.symbol,route:record.route,wallet:record.wallet,image:img})} }catch(e){setStatus(humanizeRpcError(e))}finally{setBusy(false)}}
 async function checkClaim(mintValue=claimMint,routeChoice=claimRoute){if(!address){setClaimMsg('Connect the deployer wallet first, then check claimable.');setWalletOpen(true);return}setClaimBusy(true);setClaimMsg('Reading waiting creator fee on chain...');try{const info=await checkClaimable(connection,mintValue,new PublicKey(address),routeChoice);setClaimInfo(info);setClaimMsg(info.canClaim?`Claimable found on ${info.route==='meteora'?'Meteora DBC':'pump.fun'}. Tap Claim fee, simulation runs first, then your wallet asks for signature.`:(info.claimBlockedReason||'Nothing to claim right now.'))}catch(e){setClaimInfo(null);setClaimMsg(humanizeClaimError(e))}finally{setClaimBusy(false)}}
 async function runClaim(){if(!address){setClaimMsg('Connect the deployer wallet first, then claim.');setWalletOpen(true);return}setClaimBusy(true);try{const result=await claimCreatorFee({connection,wallet:walletShim,mintValue:claimMint,choice:claimRoute,onStatus:setClaimMsg});setClaimMsg(result);const info=await checkClaimable(connection,claimMint,new PublicKey(address),claimRoute).catch(()=>null);setClaimInfo(info)}catch(e){setClaimMsg(humanizeClaimError(e))}finally{setClaimBusy(false)}}
 async function runTrade(){if(!address){setTradeMsg('Connect wallet first, then trade.');setWalletOpen(true);return}setTradeBusy(true);try{const result=await executeTrade({connection,wallet:walletShim,mintValue:tradeMint,side:tradeSide,amountText:tradeAmount,slippagePct:parseSolAmount(tradeSlippage),currency:tradeCurrency,onStatus:setTradeMsg});setTradeMsg(result);setQuoteTick(t=>t+1)}catch(e){setTradeMsg(humanizeRpcError(e))}finally{setTradeBusy(false)}}
 function pickLaunch(record:LaunchRecord){setClaimMint(record.mint);setClaimRoute(record.route);setClaimInfo(null);if(address)checkClaim(record.mint,record.route);else setClaimMsg('Connect the deployer wallet first, then tap Check claimable.')}
 function downloadManifest(){const url=URL.createObjectURL(new Blob([JSON.stringify(manifest,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='noxara-launch-manifest.json';a.click();URL.revokeObjectURL(url)}
 async function searchCoins(){if(!coinQuery.trim())return;setCoinMsg('Searching live Solana pairs...');try{const r=await fetch(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(coinQuery.trim())}`);const j=await r.json();const pairs=(j.pairs||[]).filter((p:any)=>p.chainId==='solana').slice(0,12);setCoins(pairs);setCoinMsg(pairs.length?`${pairs.length} Solana pairs found.`:'No Solana pair found for that search.')}catch{setCoinMsg('Coin search could not reach DexScreener. Try again.')} }
 const lockDate=new Date(Date.now()+Number(lockDays||0)*86400000).toLocaleDateString()

 function applyPercent(pct:number){
   if(!address){setTradeMsg('Connect wallet first, percent presets use your real balance and holding.');setWalletOpen(true);return}
   if(tradeSide==='buy'){
     const bal=tradeCurrency==='SOL'?balance:usdcBalance
     if(bal===null){setTradeMsg(`Reading your ${tradeCurrency} balance, tap percent again in a moment.`);return}
     const amt=percentAmount(bal,pct,tradeCurrency==='SOL'?0.01:0)
     if(amt<=0){setTradeMsg(pct>=100&&tradeCurrency==='SOL'?'Balance too small, 100 percent keeps 0.01 SOL back for fees.':'No balance to buy with yet.');return}
     setTradeAmount(formatAmountInput(amt))
   }else{
     if(holding===null){setTradeMsg('Reading your token holding, tap percent again in a moment.');return}
     const amt=percentAmount(holding,pct)
     if(amt<=0){setTradeMsg('Connected wallet does not hold this token yet.');return}
     setTradeAmount(formatAmountInput(amt))
   }
   setTradeQuote(null)
 }
 const boardCard=(c:BoardCoin)=>{
   const m=c.market; const ch=m?.priceChange24hPct??null
   const trend=ch===null||ch===0?'trendFlat':ch>0?'trendUp':'trendDown'
   return <div key={c.mint} className="coin">
     <b>{m?.imageUrl&&<img className="coinLogo" src={m.imageUrl} alt=""/>}{c.name} <span>${c.symbol}</span></b>
     <small>{c.route==='meteora'?'Meteora DBC':'pump.fun'} · deployer {short(c.wallet)}{m?.pairCreatedAt?` · ${new Date(m.pairCreatedAt).toLocaleDateString()}`:''}</small>
     {m?<div className="coinStats">
       <div><b className={trend}>{fmtUsd(m.priceUsd)}</b><span>Price</span></div>
       <div><b className={trend}>{fmtUsd(m.marketCapUsd)}</b><span>Market cap</span></div>
       <div><b className={trend}>{fmtUsd(m.volume24hUsd)}</b><span>24h volume</span></div>
       <div><b className={trend}>{ch===null?'Not available yet':`${ch>0?'+':''}${ch.toFixed(2)}%`}</b><span>24h change{m.txns24h!==null?` · ${m.txns24h} trades`:''}</span></div>
     </div>:<small>Market data not indexed on DexScreener yet.</small>}
     <code>{c.mint}</code>
     <div className="actions"><button className="btn" onClick={()=>openToken(c.mint,{name:c.name,symbol:c.symbol,route:c.route,wallet:c.wallet,image:m?.imageUrl||''})}>Open coin</button>
     <a className="btn secondary" href={m?.pairUrl||`https://dexscreener.com/solana/${c.mint}`} target="_blank" rel="noreferrer">DexScreener</a></div>
   </div>
 }
 const boardSection=(title:string,coins:BoardCoin[],empty:string)=><>
   <h3>{title}</h3>
   {coins.length>0?<div className="coinGrid">{coins.map(boardCard)}</div>:<div className="empty">{empty}</div>}
 </>
 const swapPanel=<div className="swapPanel"><h3>Swap · Buy / Sell</h3>
   <label>Token contract address (mint CA)</label>
   <input value={tradeMint} placeholder="Paste token CA" onChange={e=>{setTradeMint(e.target.value);setTradeQuote(null)}}/>
   <div className="routeGrid">{(['buy','sell'] as TradeSide[]).map(side=><button key={side} className={`route ${tradeSide===side?'active':''}`} onClick={()=>{setTradeSide(side);setTradeQuote(null)}}><b>{side==='buy'?'Buy':'Sell'}</b></button>)}</div>
   <div className="currencyRow"><span>Pay / receive</span>{(['SOL','USDC'] as TradeCurrency[]).map(c=><button key={c} className={`currencyBtn ${tradeCurrency===c?'active':''}`} onClick={()=>{setTradeCurrency(c);setTradeQuote(null)}}>{c}</button>)}<small>{tradeCurrency==='USDC'?'USDC routes through Jupiter into the SOL curve.':'Direct on the SOL curve.'}</small></div>
   <div className="grid2"><div><label>{tradeSide==='buy'?`Pay with · amount ${tradeCurrency}`:'Sell · amount tokens'}</label><input inputMode="decimal" value={tradeAmount} onChange={e=>setTradeAmount(e.target.value)}/>
   <div className="presetRow percentRow">{[10,25,50,75,100].map(pct=><button key={pct} className="presetBtn" onClick={()=>applyPercent(pct)}>{pct}%</button>)}</div>
   <small className="percentNote">{!address?'Connect wallet, presets use your balance and holding.':tradeSide==='buy'?`Balance ${tradeCurrency==='SOL'?(balance===null?'reading...':`${balance.toFixed(4)} SOL`):(usdcBalance===null?'reading...':`${usdcBalance.toFixed(2)} USDC`)}${tradeCurrency==='SOL'?' · 100% keeps 0.01 SOL for fees':''}`:`You hold ${holding===null?'reading...':`${holding.toLocaleString()} tokens`}`}</small></div>
   <div><label>Slippage % · manual</label><input inputMode="decimal" placeholder="type % e.g. 2.5" aria-label="Slippage percent manual" value={tradeSlippage} onChange={e=>setTradeSlippage(e.target.value)}/>
   <div className="presetRow">{[0.5,1,3].map(v=><button key={v} className={`presetBtn ${parseSolAmount(tradeSlippage)===v?'active':''}`} onClick={()=>setTradeSlippage(String(v))}>{v}%</button>)}</div></div></div>
   <div className="receiveLine"><span>You receive</span><b>{tradeQuote?(tradeQuote.side==='buy'?`${unitsToDecimal(tradeQuote.amountOut,tradeQuote.tokenDecimals)} tokens`:`${tradeQuote.currency==='USDC'?unitsToDecimal(tradeQuote.amountOut,6):lamportsToSol(tradeQuote.amountOut)} ${tradeQuote.currency}`):(quoteBusy?'quoting...':!tradeMint.trim()?'paste token CA':!(parseSolAmount(tradeAmount)>0)?'enter amount':'quote unavailable')}</b></div>
   <div className="actions"><button className="btn" disabled={tradeBusy||quoteBusy||!tradeQuote} onClick={runTrade}>{tradeBusy?'Working...':tradeSide==='buy'?'Buy token':'Sell token'}</button>
   {!address&&<button className="btn connectBtn" onClick={()=>setWalletOpen(true)}>Connect wallet</button>}</div>
   {tradeQuote&&<div className="result">Venue {tradeQuote.route==='meteora'?'Meteora DBC':tradeQuote.route==='jupiter'?'Jupiter USDC route':'pump.fun'} · {tradeQuote.side==='buy'?'Buy':'Sell'}<br/>
   You {tradeQuote.side==='buy'?`spend up to ${tradeQuote.currency==='USDC'?unitsToDecimal(tradeQuote.amountIn,6):lamportsToSol(tradeQuote.amountIn)} ${tradeQuote.currency}`:`sell ${unitsToDecimal(tradeQuote.amountIn,tradeQuote.tokenDecimals)} tokens`}<br/>
   Expected out: {tradeQuote.side==='buy'?`${unitsToDecimal(tradeQuote.amountOut,tradeQuote.tokenDecimals)} tokens`:`${tradeQuote.currency==='USDC'?unitsToDecimal(tradeQuote.amountOut,6):lamportsToSol(tradeQuote.amountOut)} ${tradeQuote.currency}`}<br/>
   Minimum out after {tradeQuote.slippagePct}% slippage: {tradeQuote.side==='buy'?`${unitsToDecimal(tradeQuote.minimumAmountOut,tradeQuote.tokenDecimals)} tokens`:`${tradeQuote.currency==='USDC'?unitsToDecimal(tradeQuote.minimumAmountOut,6):lamportsToSol(tradeQuote.minimumAmountOut)} ${tradeQuote.currency}`}<br/>{tradeQuote.detail}</div>}
   {tradeMsg&&<div className="result" style={{whiteSpace:'pre-wrap'}}>{tradeMsg}</div>}
  </div>
 return <div className="wrap">
  <div className="living" aria-hidden="true" style={{'--scroll':scrollPct} as any}>
    <img src="/logo.webp" alt=""/><div className="streams">{splitMeta.map((s,i)=><i key={s.key} style={{background:s.color,top:`${18+i*16}%`,width:`${form.split[s.key]}%`}}/>)}</div>
    <div className="flowNodes">{splitMeta.map(s=><span key={s.key} style={{borderColor:s.color}}>{s.label} {form.split[s.key]}%</span>)}</div>
  </div>

  <nav>
   <button className="iconBtn" aria-label="Open menu" onClick={()=>setDrawer(true)}>☰</button>
   <button className="logo" onClick={()=>scrollTo({top:0,behavior:'smooth'})}><img className="mark" src="/logo.webp" alt="Noxara logo"/><span>NOX<b>ARA</b></span></button>
   <div className="navLinks">{menu.slice(0,7).map(m=><button key={m.id} className={section===m.id?'active':''} onClick={()=>go(m.id as Section)}>{m.label}</button>)}</div>
   {address?<button className="walletBtn" onClick={()=>setProfileOpen(!profileOpen)}>{short(address)}</button>:<button className="walletBtn" onClick={()=>setWalletOpen(true)}>Connect wallet</button>}
  </nav>
  {profileOpen&&address&&<div className="profilePop"><b>{walletName}</b><div className="result">{address}</div><p className="muted">Balance: {balance===null?'checking...':`${balance.toFixed(4)} SOL`}</p><div className="actions"><button className="btn secondary" onClick={()=>navigator.clipboard.writeText(address)}>Copy address</button><button className="btn secondary" onClick={()=>{setProfileOpen(false);go('creator')}}>Creator earnings</button><button className="btn secondary" onClick={disconnect}>Disconnect</button></div></div>}

  <div className="groupNav">{['Market','Create','Account'].map(group=><div key={group} className="groupBlock"><div className="drawerGroup">{group}</div><div className="groupItems">{menu.filter(m=>m.group===group).map(m=>m.id==='x'
      ?<button key={m.id} className="groupItem disabled" disabled><i>{m.icon}</i>X</button>
      :<button key={m.id} className={`groupItem ${section===m.id?'active':''}`} onClick={()=>go(m.id as Section)}><i>{m.icon}</i>{m.label}</button>)}</div></div>)}</div>
  {drawer&&<><div className="scrim" onClick={()=>setDrawer(false)}/><aside className="drawer">
    <div className="drawerHead"><img src="/logo.webp" alt=""/><div><b>NOXARA</b><small>noxasol.fun · $NOXA</small></div><button className="iconBtn" onClick={()=>setDrawer(false)}>×</button></div>
    {['Market','Create','Account'].map(group=><div key={group}><div className="drawerGroup">{group}</div>{menu.filter(m=>m.group===group).map(m=>m.id==='x'
      ?<button key={m.id} className="drawerItem disabled" disabled><i>{m.icon}</i>X<small>handle not announced yet</small></button>
      :<button key={m.id} className={`drawerItem ${section===m.id?'active':''}`} onClick={()=>go(m.id as Section)}><i>{m.icon}</i>{m.label}</button>)}</div>)}
    <p className="muted small">Launch on Solana. Creator fees routed by Fee Autopilot.</p>
  </aside></>}

  {walletOpen&&<div className="modalScrim" onClick={()=>setWalletOpen(false)}><div className="walletModal" onClick={e=>e.stopPropagation()}>
    <div className="row"><div><h2>All Wallets</h2><p className="muted small">The wallet you opened Noxara with appears first.</p></div><button className="iconBtn" onClick={()=>setWalletOpen(false)}>×</button></div>
    <input placeholder="Search wallet" value={walletQuery} onChange={e=>setWalletQuery(e.target.value)}/>
    {walletMsg&&<p className="warn">{walletMsg}</p>}
    <div className="walletGrid">{walletRows.map(row=><button key={row.name} className={`walletTile ${row.detected?'detected':''}`} onClick={()=>connectWallet(row)}>
      <img src={row.logo} alt={`${row.name} logo`}/><span>{row.name}</span>{row.detected&&<em>Detected</em>}</button>)}</div>
  </div></div>}

  {section==='launch'&&<header className="hero">
   <div><div className="pill">Solana launchpad · noxasol.fun · Fee Autopilot</div>
   <h1>Launch.<br/>Then <span>autopilot.</span></h1>
   <p className="lead">Pick your contract address, launch through Meteora or pump.fun, and decide exactly where creator fees go. All to creator, or split into buyback burn, holder rewards, treasury, and team.</p>
   <div className="actions"><button className="btn" onClick={()=>go('search')}>Find contract address</button><button className="btn secondary" onClick={()=>go('launch')}>Start launch</button>{!address&&<button className="btn connectBtn" onClick={()=>setWalletOpen(true)}>Connect wallet</button>}</div>
   <div className="stats"><div><b>3%</b><span>Meteora trader fee</span></div><div><b>2.088%</b><span>creator share</span></div><div><b>0.312%</b><span>Noxara platform</span></div><div><b>1.25%</b><span>pump.fun trader fee</span></div></div></div>
   <div className="card heroCard"><div className="kicker">Creator fee per $100k volume</div><div className="big">${(100000*fee.creatorPct/100).toLocaleString()}</div>
   <p className="muted">{fee.label}. Trader pays {fee.traderPct}%. Creator gets {fee.creatorPct}% of volume on the curve. Noxara platform gets {form.route==='meteora'?'0.312%':'0%'}.</p>
   <div className="bar">{splitMeta.map(s=><div key={s.key} style={{width:`${form.split[s.key]}%`,background:s.color}}/>)}</div>
   <div className="legend">{splitMeta.map(s=><div key={s.key}><span><i className="dot" style={{background:s.color}}/>{s.label}</span><b>{form.split[s.key]}%</b></div>)}</div></div>
  </header>}

  {section==='swap'&&<section id="swap" className="card"><div className="kicker">Swap</div><h2>Buy and sell</h2>
   <p className="muted">Trade tokens on their Meteora DBC pool or pump.fun bonding curve. Paste the token CA, the chart loads here, the quote fills in automatically, simulation runs before your wallet signs.</p>
   {tradeMint.trim()&&<>{swapMarket&&<div className="row"><div><h3>{swapMarket.name} <span className="purple">${swapMarket.symbol}</span></h3><p className="muted">{swapMarket.dexId} · Price {fmtUsd(swapMarket.priceUsd)} · Market cap {fmtUsd(swapMarket.marketCapUsd)} · 24h volume {fmtUsd(swapMarket.volume24hUsd)}</p></div></div>}
   {swapMarket?.pairAddress
     ?<iframe key={swapMarket.pairAddress} className="chartFrame" title="DexScreener chart" src={chartEmbedUrl(swapMarket.pairAddress)} loading="lazy"/>
     :swapMarketMsg&&<div className="empty">{swapMarketMsg}</div>}</>}
   {swapPanel}
   <h3>Route fee preview</h3>
   <div className="routeGrid">{(['meteora','pump'] as Route[]).map(r=><button key={r} className={`route ${form.route===r?'active':''}`} onClick={()=>patch({route:r})}><b>{ROUTE_FEES[r].label}</b><p className="muted">Trader {ROUTE_FEES[r].traderPct}% · Creator {ROUTE_FEES[r].creatorPct}% · Platform {r==='meteora'?'0.312%':'0%'}</p></button>)}</div>
   <label>Trading volume USD</label><input type="number" value={volume} onChange={e=>setVolume(Number(e.target.value||0))}/>
   <div className="result">Trader fees ${ (volume*fee.traderPct/100).toLocaleString(undefined,{maximumFractionDigits:2}) } · Creator ${creatorFee.toLocaleString(undefined,{maximumFractionDigits:2})} · Noxara platform ${platformFee.toLocaleString(undefined,{maximumFractionDigits:2})}</div>
   <p className="muted small">Fee preview uses curve fees before graduation. Graduated pump.fun coins trade on PumpSwap, not the curve.</p></section>}



  {section==='coins'&&<section id="coins" className="card"><div className="kicker">Coins</div><h2>Coins</h2>
   <p className="muted">Coins launched through Noxara, sorted like Pons and pump.fun. Numbers are live from DexScreener.</p>
   {boardMsg&&<p className="muted">{boardMsg}</p>}
   {board.king&&<><h3>King of the hill</h3><div className="coinGrid kingGrid">{boardCard(board.king)}</div></>}
   {boardSection('New',board.newest,'No coin launched through Noxara yet.')}
   {boardSection('Volume',board.volume,'No coin with 24h volume yet.')}
   {boardSection('Active',board.active,'No coin with trades in the last 24h yet.')}
   <h3>Find a Solana coin</h3>
   <div className="searchRow"><input placeholder="Name, ticker, or contract address" value={coinQuery} onChange={e=>setCoinQuery(e.target.value)} onKeyDown={e=>e.key==='Enter'&&searchCoins()}/><button className="btn" onClick={searchCoins}>Search</button></div>
   <p className="muted">{coinMsg}</p><div className="coinGrid">{coins.map((p:any)=><div key={p.pairAddress} className="coin"><b>{p.baseToken?.name} <span>${p.baseToken?.symbol}</span></b><small>{p.dexId} · liquidity ${Number(p.liquidity?.usd||0).toLocaleString()} · 24h volume ${Number(p.volume?.h24||0).toLocaleString()}</small><code>{p.baseToken?.address}</code><div className="actions"><button className="btn" onClick={()=>openToken(p.baseToken?.address||'',{name:p.baseToken?.name,symbol:p.baseToken?.symbol,image:p.info?.imageUrl||''})}>Open coin · Swap</button><a className="btn secondary" href={p.url} target="_blank" rel="noreferrer">DexScreener</a></div></div>)}</div>
  </section>}

  {section==='search'&&<section id="search" className="card"><div className="kicker">Search</div><h2>Vanity contract address</h2>
   <p className="muted">Search start, end, or both together. The search runs automatically in your browser and the mint secret is never sent to a server.</p>
   <div className="grid2"><div><label>Prefix, start of CA (leave empty for any start)</label><input value={prefix} maxLength={4} placeholder="e.g. nox" disabled={searching} onChange={e=>setPrefix(e.target.value)}/></div>
   <div><label>Suffix, end of CA (leave empty for any end)</label><input value={suffix} maxLength={4} placeholder="e.g. burn" disabled={searching} onChange={e=>setSuffix(e.target.value)}/></div></div>
   <div className="result">Pattern {prefix.trim()||'…'}…{suffix.trim()||'…'} · Difficulty {difficulty} · {vanityLength} vanity characters · Expected about {Math.round(expected).toLocaleString()} attempts (case ignored) · Engine {engine} · Checked {checked.toLocaleString()}{searching||speed>0?` · Speed ${speed.toLocaleString()} addresses/sec · Estimated ${fmtEta(etaSeconds)}`:''}</div>
   {<p className="warn">Max 4 vanity characters total, prefix plus suffix, so phones do not lag or close the app. 3 characters is usually found in seconds, 4 can take longer. Search keeps running until you press Stop, and the checked counter and speed above are live.</p>}
   <div className="actions"><button className="btn" disabled={searching} onClick={findVanity}>{searching?'Searching...':'Search address'}</button><button className="btn secondary" disabled={!searching} onClick={stopSearch}>Stop</button><button className="btn secondary" onClick={randomMint}>Random mint</button></div>
   <p className="muted">{searchStatus}</p><div className="result">{mintAddress||'No mint selected yet'}</div>
   {mintAddress&&!searching&&<div className="nextPanel"><div className="kicker">Step 2 of 2</div><h3>Contract address ready</h3><p className="muted">Tap Launch this CA, then choose venue and pair, fill name, ticker, logo, banner, description, and website. This CA stays selected in preview.</p><div className="result">{mintAddress}</div><div className="actions"><button className="btn nextBtn" onClick={()=>{setLaunchStep(1);go('launch')}}>Launch this CA →</button><button className="btn secondary" onClick={()=>{navigator.clipboard.writeText(mintAddress);setCopied(true);setTimeout(()=>setCopied(false),1500)}}>{copied?'Copied':'Copy CA'}</button><button className="btn secondary" onClick={findVanity}>Search again</button></div></div>}
  </section>}

  {section==='launch'&&<section id="launch">
   <div className="sectionHead"><div className="kicker">Launch</div><h2>Launch studio</h2><p className="muted">Four steps. Venue, pair, details, then review and sign. Your contract address stays in preview.</p></div>
   <div className="steps">{['Venue','Pair','Details','Review & Sign'].map((label,i)=><button key={label} className={`step ${launchStep===i+1?'active':''}`} onClick={()=>setLaunchStep(i+1)}><b>{i+1}</b> {label}</button>)}</div>
   <div className="launchStack"><div className="card">
    {launchStep===1&&<><h3>1. Choose venue</h3><p className="muted">Where the coin launches and where creator fees come from.</p>
     <div className="routeGrid">{(['meteora','pump'] as Route[]).map(r=><button key={r} className={`route ${form.route===r?'active':''}`} onClick={()=>patch({route:r})}><b>{ROUTE_FEES[r].label}</b><p className="muted">Trader {ROUTE_FEES[r].traderPct}% · Creator {ROUTE_FEES[r].creatorPct}% · Noxara {r==='meteora'?'0.312%':'0%'}</p></button>)}</div>
     <div className="actions"><button className="btn nextBtn" onClick={()=>setLaunchStep(2)}>Continue to Pair →</button></div></>}
    {launchStep===2&&<><h3>2. Choose pair</h3><p className="muted">Quote asset traders buy with. SOL is live on both venues today.</p>
     <div className="routeGrid">{['SOL','USDC','USDT'].map(q=><button key={q} disabled={q!=='SOL'} className={`route ${pair===q?'active':''}`} onClick={()=>setPair(q)}><b>{q}</b><p className="muted">{q==='SOL'?'Live pair for Meteora and pump.fun deploys':'Not live yet on Noxara deploy, shown so the choice is clear'}</p></button>)}</div>
     <div className="actions"><button className="btn secondary" onClick={()=>setLaunchStep(1)}>Back</button><button className="btn nextBtn" onClick={()=>{setLaunchStep(3);setTimeout(()=>document.getElementById('token-name')?.focus({preventScroll:true}),300)}}>Continue to Details →</button></div></>}
    {launchStep===3&&<><h3>3. Token details</h3>
    <label>Name</label><input id="token-name" value={form.name} placeholder="Token name" onChange={e=>patch({name:e.target.value})}/>
    <label>Ticker</label><input value={form.symbol} maxLength={10} placeholder="TICKER" onChange={e=>patch({symbol:e.target.value.toUpperCase()})}/>
    <label>Logo image</label><input type="file" accept="image/*" onChange={e=>{const f=e.target.files?.[0]||null;setImageFile(f);setImagePreview(f?URL.createObjectURL(f):'')}}/>
    {imagePreview&&<div className="uploadPreview"><img className="logoThumb" src={imagePreview} alt="Selected logo preview"/><div><b>Logo selected</b><small>{imageFile?.name} · {(imageFile!.size/1024).toFixed(0)} KB</small></div></div>}
    <label>Banner image (optional)</label><input type="file" accept="image/*" onChange={e=>{const f=e.target.files?.[0]||null;setBannerFile(f);setBannerPreview(f?URL.createObjectURL(f):'')}}/>
    {bannerPreview&&<div className="uploadPreview banner"><img className="bannerThumb" src={bannerPreview} alt="Selected banner preview"/><div><b>Banner selected</b><small>{bannerFile?.name} · {(bannerFile!.size/1024).toFixed(0)} KB</small></div></div>}
    <p className="muted small">Metadata is created automatically from your logo and banner when you deploy.</p>
    <label>Description (optional)</label><textarea rows={2} value={form.description} placeholder="What is this token for?" onChange={e=>patch({description:e.target.value})}/>
    <label>Website</label><input value={form.website} placeholder="https://your-site.com" onChange={e=>patch({website:e.target.value})}/>
    <label>X / Twitter (optional)</label><input value={form.twitter} placeholder="https://x.com/yourhandle" onChange={e=>patch({twitter:e.target.value})}/>
    <label>Telegram (optional)</label><input value={form.telegram} placeholder="https://t.me/yourgroup" onChange={e=>patch({telegram:e.target.value})}/>
    <label>First buy SOL</label><input inputMode="decimal" value={form.initialBuySol} onChange={e=>patch({initialBuySol:e.target.value})}/>
    <h3>Fee Autopilot</h3><p className="muted">Deployer chooses the split manually. Creator can take 100%, any bucket can be 0%.</p>
    {splitMeta.map(sm=><SplitControl key={sm.key} label={sm.label} value={form.split[sm.key]} onChange={v=>setSplit(sm.key,v)}/>)}
    <p className={total===100?'ok':'error'}>Total {total}%</p>
    <label>Treasury wallet (if treasury above 0%)</label><input value={form.treasuryWallet} onChange={e=>patch({treasuryWallet:e.target.value})}/>
    <label>Team wallet (if team above 0%)</label><input value={form.teamWallet} onChange={e=>patch({teamWallet:e.target.value})}/>
    <details className="advanced"><summary>Advanced</summary>
    <label>Metadata URI (only if you already have one)</label><input value={form.metadataUri} placeholder="Leave empty to create it from your image" onChange={e=>patch({metadataUri:e.target.value})}/>
    </details>
    <div className="actions"><button className="btn secondary" onClick={()=>setLaunchStep(2)}>Back</button><button className="btn nextBtn" onClick={()=>setLaunchStep(4)}>Continue to Review →</button></div></>}
    {launchStep===4&&<><h3>4. Review & sign</h3>
     <div className="result">Venue {fee.label} · Pair {pair}<br/>Name {form.name||'(empty)'} · Ticker ${form.symbol||'(empty)'}<br/>First buy {form.initialBuySol||0} SOL · Creator wallet {address||'connect wallet first'}<br/>Fee Autopilot creator {form.split.creator}% · buyback burn {form.split.buybackBurn}% · holder rewards {form.split.holderRewards}% · treasury {form.split.treasury}% · team {form.split.team}%<br/>Trader fee {fee.traderPct}% · Creator {fee.creatorPct}% of volume · Noxara {form.route==='meteora'?'0.312%':'0%'} of volume</div>
     {form.route==='meteora'&&form.split.creator<100&&<p className="warn small">Meteora pays creator fee to the creator wallet only today, the split executor is not live on this route yet. Set Creator to 100% in Details, or switch venue to pump.fun for treasury and team shares on chain.</p>}
     {form.route==='pump'&&(form.split.buybackBurn>0||form.split.holderRewards>0)&&<p className="warn small">Buyback burn and holder rewards are not live on pump.fun yet. Set those buckets to 0 in Details, creator treasury and team shares are set on chain at deploy.</p>}
     <p className="warn small">Simulation runs before signing. Deploy asks your connected wallet to sign. Nothing is sent by simulation.</p>
     <div className="actions"><button className="btn secondary" onClick={()=>setLaunchStep(3)}>Back</button><button className="btn secondary" disabled={busy} onClick={()=>run(true)}>Simulate deploy</button><button className="btn nextBtn" disabled={busy} onClick={()=>run(false)}>Deploy token</button><button className="btn secondary" onClick={downloadManifest}>Download manifest</button></div>
     <div className="result status">{status}</div></>}
   </div>
   <div className="card previewCard"><h3>Preview</h3>
    {bannerPreview&&<img className="bannerImg" src={bannerPreview} alt="Token banner preview"/>}
    <div className="row">{imagePreview?<img className="previewImg" src={imagePreview} alt="Token preview"/>:<img className="previewImg" src="/logo.webp" alt="Noxara logo"/>}<div><div className="big">{form.name||'Token name'}</div><div className="purple">${form.symbol||'TICKER'} · {fee.label} · Pair {pair}</div><p className="muted">{form.description||'Your description will appear here.'}</p></div></div>
    <label>Contract address</label><div className="result caPreview">{mintAddress?(()=>{const suf=suffix.trim();const pre=prefix.trim();const hlSuf=suf&&mintAddress.toLowerCase().endsWith(suf.toLowerCase());const hlPre=pre&&mintAddress.toLowerCase().startsWith(pre.toLowerCase());return <span>{hlPre?<mark>{mintAddress.slice(0,pre.length)}</mark>:null}{mintAddress.slice(hlPre?pre.length:0,hlSuf?mintAddress.length-suf.length:undefined)}{hlSuf?<mark>{mintAddress.slice(mintAddress.length-suf.length)}</mark>:null}</span>})():'No CA selected yet, find one in Search or a random mint is made at deploy.'}</div>
    <div className="result">First buy {form.initialBuySol||0} SOL · Creator fee on ${volume.toLocaleString()} volume: ${creatorFee.toLocaleString(undefined,{maximumFractionDigits:2})}</div>
    <div className="bar">{splitMeta.map(sm=><div key={sm.key} style={{width:`${form.split[sm.key]}%`,background:sm.color}}/>)}</div>
    <p className="muted small">Fee Autopilot split shown above. Website {form.website||'(none)'}</p>
   </div></div>
  </section>}

  {section==='fees'&&<section id="fees" className="grid2"><div className="card"><div className="kicker">Fees</div><h2>Fee Autopilot split</h2>
   <p className="muted">Deployer chooses manually. Creator can take 100%. Any bucket can be 0%.</p>
   <div className="actions"><button className="btn secondary" onClick={()=>patch({split:{creator:100,buybackBurn:0,holderRewards:0,treasury:0,team:0}})}>100% creator</button><button className="btn secondary" onClick={()=>patch({split:{creator:40,buybackBurn:25,holderRewards:15,treasury:10,team:10}})}>Balanced</button><button className="btn secondary" onClick={()=>patch({split:{creator:50,buybackBurn:50,holderRewards:0,treasury:0,team:0}})}>Burn heavy</button></div>
   {splitMeta.map(s=><SplitControl key={s.key} label={s.label} value={form.split[s.key]} onChange={v=>setSplit(s.key,v)}/>)}
   <p className={total===100?'ok':'error'}>Total {total}%</p>
   <label>Creator wallet</label><input value={address} placeholder="Connect wallet to auto-fill" readOnly/>
   <label>Treasury wallet</label><input value={form.treasuryWallet} onChange={e=>patch({treasuryWallet:e.target.value})}/>
   <label>Team wallet</label><input value={form.teamWallet} onChange={e=>patch({teamWallet:e.target.value})}/></div>
   <div className="card"><h2>Where fees accumulate</h2><div className="feeTable">
    <div><b>Meteora</b><span>Trader 3% · Creator 2.088% · Noxara 0.312%</span><p>Creator and platform fees accumulate in the token pool, then claim to creator wallet and Noxara platform wallet.</p></div>
    <div><b>pump.fun</b><span>Trader 1.25% · Creator 0.3% · Noxara 0%</span><p>Creator fee accumulates in the pump.fun fee vault, then creator claims it.</p></div></div>
    <div className="bar">{splitMeta.map(s=><div key={s.key} style={{width:`${form.split[s.key]}%`,background:s.color}}/>)}</div>
    {splitMeta.map(s=><div className="legendLine" key={s.key}><span>{s.label}</span><b>${(creatorFee*form.split[s.key]/100).toLocaleString(undefined,{maximumFractionDigits:2})}</b></div>)}
    <p className="warn small">Honest status: split settings and manifest are live. Full automatic buyback, burn, and holder reward execution still needs the Noxara vault and keeper deployed and tested.</p></div></section>}

  {section==='lock'&&<section id="lock" className="card"><div className="kicker">Lock</div><h2>Lock planner</h2>
   <div className="grid2"><div><label>Amount to lock, percent of supply</label><input type="number" value={lockAmount} onChange={e=>setLockAmount(e.target.value)}/></div>
   <div><label>Lock duration, days</label><input type="number" value={lockDays} onChange={e=>setLockDays(e.target.value)}/></div></div>
   <div className="result">Plan: lock {lockAmount||0}% until {lockDate}. Meteora migrated liquidity is permanently locked by route design.</div>
   <p className="muted">Token lock execution is not connected yet, so Noxara will not pretend a lock transaction happened. Use this planner in your launch manifest until the lock route is deployed and tested.</p>
   <button className="btn secondary" onClick={downloadManifest}>Save plan in manifest</button></section>}

  {section==='creator'&&<section id="creator" className="card"><div className="kicker">Creator</div><h2>Creator earnings</h2>
   <p className="muted">Claim creator fee here. Connect the deployer wallet, pick your launch or paste the token CA, tap Check claimable, then Claim fee. Simulation runs before your wallet signs, and the fee lands in the creator wallet, not the Noxara platform wallet. Keep a little SOL in the deployer wallet for the claim transaction fee.</p>
   {address?<div className="result">{walletName} · {address}<br/>Balance {balance===null?'checking...':`${balance.toFixed(4)} SOL`}</div>
   :<div className="actions"><button className="btn connectBtn" onClick={()=>setWalletOpen(true)}>Connect deployer wallet</button></div>}
   {launches.length>0?<><h3>Launched from this browser</h3><div className="coinGrid">{launches.map(r=><div key={r.mint} className="coin"><b>{r.name||'Token'} ${r.symbol}</b><span>{r.route==='meteora'?'Meteora DBC':'pump.fun'} · {new Date(r.deployedAt).toLocaleString()}</span><code>{r.mint}</code><small>{address&&r.wallet!==address?'Deployer wallet differs from connected wallet':`Deployer ${short(r.wallet)}`}</small><div className="actions"><button className="btn" onClick={()=>openToken(r.mint,{name:r.name,symbol:r.symbol,route:r.route,wallet:r.wallet})}>Open coin · Swap</button><button className="btn secondary" onClick={()=>pickLaunch(r)}>Check claimable</button><a className="btn secondary" href={`https://solscan.io/token/${r.mint}`} target="_blank" rel="noreferrer">Explorer</a><a className="btn secondary" href={r.route==='pump'?`https://pump.fun/coin/${r.mint}`:`https://dexscreener.com/solana/${r.mint}`} target="_blank" rel="noreferrer">{r.route==='pump'?'pump.fun':'DexScreener'}</a><button className="btn secondary" onClick={()=>openToken(r.mint,{name:r.name,symbol:r.symbol,route:r.route,wallet:r.wallet})}>Swap</button></div></div>)}</div></>
   :<div className="empty">No launch saved in this browser yet. After a deploy confirms here it appears above. Launched from another browser or wallet app? Paste the token CA below.</div>}
   <label>Token contract address (mint CA)</label>
   <input value={claimMint} placeholder="Paste token CA" onChange={e=>{setClaimMint(e.target.value);setClaimInfo(null)}}/>
   <label>Route</label>
   <div className="routeGrid">{([['auto','Auto detect'],['meteora','Meteora DBC'],['pump','pump.fun']] as Array<[ClaimRouteChoice,string]>).map(([value,label])=><button key={value} className={`route ${claimRoute===value?'active':''}`} onClick={()=>{setClaimRoute(value);setClaimInfo(null)}}><b>{label}</b></button>)}</div>
   <div className="actions">
    <button className="btn secondary" disabled={claimBusy||!claimMint.trim()} onClick={()=>checkClaim()}>{claimBusy?'Checking...':'Check claimable'}</button>
    <button className="btn" disabled={claimBusy||!claimInfo?.canClaim} onClick={runClaim}>Claim fee</button>
   </div>
   {claimInfo&&<div className="result">
    Route {claimInfo.route==='meteora'?'Meteora DBC':'pump.fun'} · Mint {claimInfo.mint}<br/>
    Claimable waiting: {lamportsToSol(claimInfo.claimableLamports)} SOL<br/>
    {claimInfo.shareholders?<>Your share to this wallet: {lamportsToSol(claimInfo.yourLamports)} SOL<br/>Shareholders: {claimInfo.shareholders.map(s=>`${short(s.address)} ${(s.shareBps/100).toFixed(2)}%`).join(' · ')}<br/></>:<>To this wallet: {lamportsToSol(claimInfo.yourLamports)} SOL<br/></>}
    {!claimInfo.claimableBaseUnits.isZero()&&<>Plus base token fee: {claimInfo.claimableBaseUnits.toString()} smallest units<br/></>}
    Creator {claimInfo.creator}<br/>{claimInfo.detail}
    {claimInfo.claimBlockedReason&&<><br/>Claim is off because: {claimInfo.claimBlockedReason}</>}
   </div>}
   {!claimInfo&&<p className="muted small">Claim fee stays off until Check claimable finds waiting fee for the connected wallet.</p>}
   <div className="result" style={{whiteSpace:'pre-wrap'}}>{claimMsg}</div>
  </section>}

  {section==='platform'&&<section id="platform" className="card"><div className="kicker">Account</div><h2>Platform earnings</h2>
   <p className="muted">Platform fee from every coin deployed through Noxara, collected in one place. Meteora coins pay the platform 0.312% of volume into the pool, pump.fun coins pay 0% right now. The total below is read on chain from each pool.</p>
   <div className="result">Platform fee wallet, receives platform fees, not a token contract address:<br/>{PLATFORM_WALLET}<br/>Wallet balance: {platformGas===null?'checking...':`${(platformGas/1e9).toFixed(6)} SOL`}</div>
   {platformGas!==null&&platformGas<10000&&<p className="warn">Platform wallet holds almost no SOL for gas. Send a little SOL to the platform wallet first, the waiting fee cannot pay its own claim gas.</p>}
   {platformRows?<>
    <div className="stats"><div><b>{lamportsToSol(totalClaimable(platformRows))} SOL</b><span>Total claimable{solUsd?` · about $${(Number(lamportsToSol(totalClaimable(platformRows)))*solUsd).toFixed(2)}`:''}</span></div><div><b>{platformRows.length}</b><span>Noxara coins checked</span></div></div>
    <div className="coinGrid">{platformRows.map(r=><div key={r.coin.mint} className="coin"><b>{r.coin.name} ${r.coin.symbol}</b><span>{r.coin.route==='meteora'?'Meteora DBC':'pump.fun'} · claimable {lamportsToSol(r.claimableLamports)} SOL{solUsd&&!r.claimableLamports.isZero()?` · about $${(Number(lamportsToSol(r.claimableLamports))*solUsd).toFixed(2)}`:''}</span><code>{r.coin.mint}</code><small>{r.note}</small><div className="actions"><button className="btn secondary" onClick={()=>openToken(r.coin.mint,{name:r.coin.name,symbol:r.coin.symbol,route:r.coin.route})}>Open coin</button></div></div>)}</div>
   </>:<div className="empty">Reading platform fee on chain...</div>}
   <div className="actions">
    <button className="btn secondary" disabled={platformBusy} onClick={loadPlatform}>{platformBusy?'Checking...':'Refresh total'}</button>
    <button className="btn" disabled={platformBusy||!platformRows||totalClaimable(platformRows).isZero()||address!==PLATFORM_WALLET} onClick={runPlatformClaim}>Claim all</button>
    {address!==PLATFORM_WALLET&&<button className="btn connectBtn" onClick={()=>setWalletOpen(true)}>Connect platform wallet</button>}
   </div>
   {address&&address!==PLATFORM_WALLET&&<p className="muted small">Connected wallet is not the platform wallet, so Claim all stays off. The total above is public, anyone can read it on chain.</p>}
   {!address&&<p className="muted small">Anyone can see the public total. Claim all only turns on for the platform wallet.</p>}
   {platformMsg&&<div className="result" style={{whiteSpace:'pre-wrap'}}>{platformMsg}</div>}
  </section>}

  {section==='portfolio'&&<section id="portfolio" className="card"><div className="kicker">Portfolio</div><h2>Your Noxara portfolio</h2>
   {address?<><div className="result">{walletName} · {address}<br/>Balance {balance===null?'checking...':`${balance.toFixed(4)} SOL`}</div>{launches.filter(r=>r.wallet===address).length>0?<div className="coinGrid">{launches.filter(r=>r.wallet===address).map(r=><div key={r.mint} className="coin"><b>{r.name||'Token'} ${r.symbol}</b><span>{r.route==='meteora'?'Meteora DBC':'pump.fun'} · {new Date(r.deployedAt).toLocaleString()}</span><code>{r.mint}</code><div className="actions"><a className="btn secondary" href={`https://solscan.io/token/${r.mint}`} target="_blank" rel="noreferrer">Explorer</a><button className="btn secondary" onClick={()=>openToken(r.mint,{name:r.name,symbol:r.symbol,route:r.route,wallet:r.wallet})}>Swap</button><button className="btn secondary" onClick={()=>{pickLaunch(r);go('creator')}}>Claim fee</button></div></div>)}</div>:<div className="empty">No Noxara launch from this browser for this wallet yet. Launches you deploy here appear in Portfolio and Creator earnings.</div>}<div className="actions"><button className="btn secondary" onClick={()=>navigator.clipboard.writeText(address)}>Copy address</button><button className="btn secondary" onClick={disconnect}>Disconnect</button></div></>
   :<><p className="muted">Connect wallet to load your Solana address and SOL balance.</p><button className="btn connectBtn" onClick={()=>setWalletOpen(true)}>Connect wallet</button></>}</section>}

  {section==='noxa'&&<section id="noxa" className="card noxaCard"><img src="/logo.webp" alt="Noxara logo"/><div><div className="kicker">Platform token</div><h2>$NOXA</h2><p className="muted">Coming soon. No official contract address has been announced. Any $NOXA contract you see elsewhere is not confirmed by Noxara.</p><button className="btn secondary" disabled>Coming soon</button></div></section>}

  {section==='token'&&detailMint&&<section id="token" className="card">
   <div className="kicker">Coin detail</div>
   <div className="row">{(detailMeta.image||market?.imageUrl)?<img className="previewImg" src={detailMeta.image||market!.imageUrl!} alt="Coin logo"/>:<img className="previewImg" src="/logo.webp" alt="Coin logo"/>}
   <div><h2>{detailMeta.name||market?.name||'Token'} <span className="purple">${detailMeta.symbol||market?.symbol||''}</span></h2>
   <p className="muted">{detailMeta.route==='meteora'?'Meteora DBC':detailMeta.route==='pump'?'pump.fun':(market?.dexId||'Venue read on swap quote')}{detailMeta.wallet?` · Creator ${short(detailMeta.wallet)}`:''}</p></div></div>
   <label>Contract address</label><div className="result">{detailMint}</div>
   <div className="actions"><button className="btn" onClick={()=>{navigator.clipboard.writeText(coinUrl(detailMint,location.origin));setLinkCopied(true);setTimeout(()=>setLinkCopied(false),1500)}}>{linkCopied?'Link copied':'Copy coin link'}</button>
   <button className="btn secondary" onClick={()=>{navigator.clipboard.writeText(detailMint);setDetailCopied(true);setTimeout(()=>setDetailCopied(false),1500)}}>{detailCopied?'Copied':'Copy CA'}</button>
   <a className="btn secondary" href={`https://solscan.io/token/${detailMint}`} target="_blank" rel="noreferrer">Explorer</a>
   <a className="btn secondary" href={market?.pairUrl||`https://dexscreener.com/solana/${detailMint}`} target="_blank" rel="noreferrer">DexScreener</a>
   {detailMeta.route==='pump'&&<a className="btn secondary" href={`https://pump.fun/coin/${detailMint}`} target="_blank" rel="noreferrer">pump.fun</a>}
   <button className="btn secondary" onClick={()=>go('creator')}>Creator earnings · Claim fee</button></div>
   {(()=>{const ch=market?.priceChange24hPct??null;const trend=ch===null||ch===0?'trendFlat':ch>0?'trendUp':'trendDown';return <>
   <div className="stats">
    <div><b className={trend}>{fmtUsd(market?.priceUsd??null)}</b><span>Price</span></div>
    <div><b className={trend}>{fmtUsd(market?.marketCapUsd??null)}</b><span>Market cap</span></div>
    <div><b>{fmtUsd(market?.liquidityUsd??null)}</b><span>Liquidity</span></div>
    <div><b className={trend}>{fmtUsd(market?.volume24hUsd??null)}</b><span>24h volume</span></div>
   </div>
   {ch!==null&&market&&<p className="muted"><span className={trend}>24h change {ch>0?'+':''}{ch.toFixed(2)}%</span> · {market.txns24h??0} trades 24h · Pair {short(market.pairAddress)}</p>}
   </>})()}
   {marketMsg&&<p className="muted">{marketMsg}</p>}
   {market?.pairAddress
     ?<iframe className="chartFrame" title="DexScreener chart" src={chartEmbedUrl(market.pairAddress)} loading="lazy"/>
     :<div className="empty">Chart is being prepared. The pair is not indexed on DexScreener yet, so no chart is shown instead of a fake one. Swap below reads the curve on chain.</div>}
   {swapPanel}
  </section>}

  <footer className="footer"><img src="/logo.webp" alt=""/><div><b>NOXARA</b> · noxasol.fun<br/>Most memecoins lose value. Never share a mint secret key or wallet seed phrase. X handle not announced yet.</div></footer>
 </div>
}
