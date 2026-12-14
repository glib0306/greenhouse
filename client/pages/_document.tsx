import React from 'react';
import Document, { Html, Head, Main, NextScript } from 'next/document';

// Applies the saved colour theme and layout before the first paint, so the page does not flash the default theme.
const EARLY = "(function(){try{var a=JSON.parse(localStorage.getItem('ghn_appearance')||'{}')||{};var m=a.mode||localStorage.getItem('ghn_theme')||'dark';" +
  "if(m==='system'){m=window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';}" +
  "var h=document.documentElement;h.setAttribute('data-theme',m==='light'?'light':'dark');" +
  "['palette','nav','topnav','density','width','corners','text'].forEach(function(k){if(a[k])h.setAttribute('data-'+k,String(a[k]).replace(/[^a-z]/g,''));});}catch(e){}})();";

export default class MyDocument extends Document {
  render() {
    return (
      <Html>
        <Head />
        <body>
          <script dangerouslySetInnerHTML={{ __html: EARLY }} />
          <Main />
          <NextScript />
        </body>
      </Html>
    );
  }
}
