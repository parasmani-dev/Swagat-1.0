if (window.isSecureContext && window.top === window && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(error => {
    console.warn('Swagat service worker registration failed.', error);
  });
}
