onmessage = async ({data: {family, source}}) => {
  const font = new FontFace(family, source);
  fonts.add(font);
  postMessage(await font.load().then(() => 'loaded', error => error.name));
};
