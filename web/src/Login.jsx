import { useEffect, useState } from 'react';
import { api } from './lib.js';
import { Icon } from './icons.jsx';

export default function Login({ pinLength = 6, onDone }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (pin.length !== pinLength || busy) return;
    setBusy(true);
    api.login(pin).then(onDone).catch((e) => { setErr(e.message); setPin(''); navigator.vibrate?.(80); })
      .finally(() => setBusy(false));
  }, [pin]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < pinLength ? p + e.key : p));
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pinLength]);

  const press = (d) => { setErr(''); setPin((p) => (p.length < pinLength ? p + d : p)); };

  return (
    <div className="login">
      <div className="login-head">
        <div className="logo"><Icon name="play" size={26} /></div>
        <h1>Driveway</h1>
        <p>Enter the PIN shown on your Mac</p>
      </div>
      <div className={`dots ${err ? 'shake' : ''}`} aria-label={`${pin.length} of ${pinLength} digits entered`}>
        {Array.from({ length: pinLength }, (_, i) => <span key={i} className={i < pin.length ? 'on' : ''} />)}
      </div>
      <div className="login-err" role="alert">{err}</div>
      <div className="pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} onClick={() => press(d)} disabled={busy}>{d}</button>
        ))}
        <span />
        <button onClick={() => press('0')} disabled={busy}>0</button>
        <button className="pad-del" onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete"><Icon name="back" /></button>
      </div>
    </div>
  );
}
