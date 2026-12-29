// Keep the request separate from file contents. The desktop recognizes the
// header of each subsequent text block in DSH's persisted user messages.
export function promptBlocks(prompt, attachments = []) {
  const blocks = [{ type: 'text', text: prompt }]
  for (const { info, data } of attachments) {
    const header = '\n\n[Bevy Harness attachment] ' + JSON.stringify(info) + '\n'
    if (info.mimeType === 'text/plain') {
      blocks.push({ type: 'text', text: header + data })
    } else {
      blocks.push({ type: 'text', text: header })
      blocks.push({ type: 'image', data, mimeType: info.mimeType })
    }
  }
  return blocks
}
