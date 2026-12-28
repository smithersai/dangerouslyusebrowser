// Use the public card for link previews, including on pages served without JavaScript.
export function pageMetadata(path, title, description) {
  const url = 'https://dangerouslyusebrowser.smithers.sh' + path;
  const image = 'https://smithers.sh/brand-assets/smithers-dub.png';
  return `<title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${url}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Smithers">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Smithers Dub">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="Smithers Dub">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141521">
  <link rel="apple-touch-icon" href="https://smithers.sh/apple-touch-icon.png">`;
}
