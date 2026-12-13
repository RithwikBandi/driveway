import { useEffect, useState } from 'react';
import { api, useRoute, setDriveName } from './lib.js';
import { Spinner, Empty } from './ui.jsx';
import Login from './Login.jsx';
import Home from './Home.jsx';
import Folder from './Folder.jsx';
import Player from './Player.jsx';
import Photo from './Photo.jsx';
import Search from './Search.jsx';
import Shell from './Shell.jsx';

export default function App() {
  const [status, setStatus] = useState(null);
  const route = useRoute();

  const refresh = () => api.status().then((st) => { setDriveName(st.driveName); setStatus(st); }).catch(() => setStatus({ authed: false, drive: false, offline: true }));
  useEffect(() => {
    refresh();
    // Logged out (e.g. the PIN was changed on the Mac): show the PIN pad at once, then ask the
    // server again so the pad has the current PIN length.
    const out = () => { setStatus((s) => ({ ...(s || {}), authed: false })); refresh(); };
    window.addEventListener('rm-logout', out);
    return () => window.removeEventListener('rm-logout', out);
  }, []);

  if (!status) return <div className="center-screen"><Spinner /></div>;
  if (status.offline) {
    return (
      <div className="center-screen">
        <Empty icon="drive" title="Can't reach your Mac" text="Make sure the Mac is awake, Driveway is running, and you're on the same Wi-Fi."
          action={<button className="btn" onClick={refresh}>Try again</button>} />
      </div>
    );
  }
  if (!status.authed) return <Login pinLength={status.pinLength || 6} onDone={refresh} />;
  if (!status.drive) {
    return (
      <div className="center-screen">
        <Empty icon="drive" title="Drive not connected" text={`Plug ${status.driveName ? `"${status.driveName}"` : 'your drive'} into the Mac, then try again.`}
          action={<button className="btn" onClick={refresh}>Try again</button>} />
      </div>
    );
  }

  // The player and photo viewer are full screen; everything else sits in the app frame.
  if (route.name === 'video') return <Player path={route.arg} />;
  if (route.name === 'photo') return <Photo path={route.arg} />;
  return (
    <Shell route={route}>
      {route.name === 'folder' ? <Folder key={route.arg} path={route.arg} />
        : route.name === 'search' ? <Search initial={route.query?.get('q') || ''} />
          : <Home />}
    </Shell>
  );
}
