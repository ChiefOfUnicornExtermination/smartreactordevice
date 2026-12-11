const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();

// Cookie parsing middleware
app.use((req, res, next) => {
  const cookies = {};
  if (req.headers.cookie) {
    req.headers.cookie.split(';').forEach(cookie => {
      const [name, value] = cookie.trim().split('=');
      cookies[name] = decodeURIComponent(value || '');
    });
  }
  req.cookies = cookies;
  next();
});

// Helper to inject inline theme script into HTML
// This script runs synchronously and loads theme CSS AFTER all other stylesheets
// ensuring theme variables have highest priority
function injectThemeScript(html, theme) {
  const inlineScript = `<script>
(function() {
  const theme = '${theme}';
  document.documentElement.setAttribute('data-theme', theme);
  
  // Create link that will be inserted at END of head (highest priority)
  const link = document.createElement('link');
  link.id = 'theme-stylesheet';
  link.rel = 'stylesheet';
  link.href = '/styles/' + theme + '.css';
  
  // Insert at end of <head> so it loads AFTER style.css
  // This ensures theme variables override base styles
  document.head.appendChild(link);
  
  localStorage.setItem('preferred_theme', theme);
})();
</script>`;
  
  // Insert right before </head> closing tag so it runs last
  return html.replace(/<\/head>/, inlineScript + '</head>');
}

// Runtime storefront configuration (publishable key only; never put secrets here)
app.get('/config.js', (req, res) => {
  const config = { stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '' };
  res.type('application/javascript').set('Cache-Control', 'no-store');
  res.send('window.STOREFRONT_CONFIG = ' + JSON.stringify(config).replace(/</g, '\\u003c') + ';');
});

// HTML routes with theme injection (must come BEFORE static middleware)
const htmlFiles = ['index.html', 'shop.html', 'product.html', 'cart.html', 'checkout.html', 'devices.html', 'purchase-success.html', 'about.html', 'contact.html'];

htmlFiles.forEach(file => {
  app.get(`/${file}`, (req, res) => {
    const savedTheme = req.cookies.preferred_theme;
    const theme = (savedTheme && ['light', 'dark'].includes(savedTheme)) ? savedTheme : 'light';
    
    res.setHeader('Set-Cookie', `preferred_theme=${theme}; Path=/; Max-Age=${365*24*60*60}; SameSite=Lax`);
    
    const filePath = path.join(__dirname, 'public', file);
    try {
      let html = fs.readFileSync(filePath, 'utf-8');
      html = injectThemeScript(html, theme);
      res.send(html);
    } catch (err) {
      res.status(404).send('File not found');
    }
  });
});

// Serve static files from public/ (images, CSS, JS, etc.)
app.use(express.static(path.join(__dirname, 'public')));

// Fallback for unknown routes - return index.html
app.get('*', (req, res) => {
  const savedTheme = req.cookies.preferred_theme;
  const theme = (savedTheme && ['light', 'dark'].includes(savedTheme)) ? savedTheme : 'light';
  
  res.setHeader('Set-Cookie', `preferred_theme=${theme}; Path=/; Max-Age=${365*24*60*60}; SameSite=Lax`);
  
  try {
    let html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf-8');
    html = injectThemeScript(html, theme);
    res.send(html);
  } catch (err) {
    res.status(404).send('File not found');
  }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n--- Smart Device Web UI ---`);
  console.log(`🌐 Serving on port ${PORT}`);
  console.log('✅ Theme system: Server-side injection + no-flash inline script');
  console.log('✅ Theme CSS loaded AFTER base styles for maximum priority');
});
