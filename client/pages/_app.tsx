import React, { useEffect } from 'react';
import type { AppProps } from 'next/app';
import Head from 'next/head';
import { useRouter } from 'next/router';
import 'leaflet/dist/leaflet.css';
import '../styles/globals.css';
import { AppProvider, useApp } from '../lib/app';
import Layout from '../components/Layout';
import { BRAND } from '../lib/brand';
import { Loading, Toasts } from '../components/ui';

function DocTitle() {
  const { L } = useApp();
  return <Head><title>{L(BRAND.short + ' · ' + BRAND.full_en, BRAND.full_zh + '（' + BRAND.short + '）')}</title></Head>;
}

function Gate({ children }: { children: React.ReactNode }) {
  const { user, ready } = useApp();
  const router = useRouter();
  const isLogin = router.pathname === '/login';
  useEffect(() => { if (ready && !user && !isLogin) router.replace('/login?next=' + encodeURIComponent(router.asPath)); }, [ready, user, isLogin]);
  if (isLogin) return <>{children}<Toasts /></>;
  if (!ready || !user) return <div className="login-wrap"><Loading /></div>;
  return <Layout>{children}</Layout>;
}

export default function App({ Component, pageProps }: AppProps) {
  return (
    <AppProvider>
      <Head><meta name="viewport" content="width=device-width, initial-scale=1" /></Head>
      <DocTitle />
      <Gate><Component {...pageProps} /></Gate>
    </AppProvider>
  );
}
