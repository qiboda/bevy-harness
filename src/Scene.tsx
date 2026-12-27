const grid = Array.from({ length: 21 }, (_, i) => (i - 10) * 13)

// The three faces share an isometric grid with the axes behind the target name.
export function Scene() {
  return (
    <svg className="scene" viewBox="0 0 300 144" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="glass" x2=".25" y2="1">
          <stop stopColor="#a6ffe2" stopOpacity=".8" />
          <stop offset="1" stopColor="#40cda6" stopOpacity=".25" />
        </linearGradient>
        <linearGradient id="shadow" x2=".6" y2="1">
          <stop stopColor="#40e0ae" stopOpacity=".44" />
          <stop offset="1" stopColor="#49daba" stopOpacity=".07" />
        </linearGradient>
        <radialGradient id="halo">
          <stop stopColor="#36eeb0" stopOpacity=".19" />
          <stop offset="1" stopColor="#40dfb9" stopOpacity="0" />
        </radialGradient>
        <g id="isoBox" strokeLinejoin="round">
          <path d="M0 -42 38 -22 0 -2 -38 -22Z" fill="url(#glass)" />
          <path d="M-38 -22 0 -2V42L-38 22Z" fill="url(#shadow)" />
          <path d="M38 -22 0 -2V42L38 22Z" fill="#55dcb7" fillOpacity=".09" />
          <path d="M0 -42V2l38 20M0 2l-38 20" strokeDasharray="2 3" opacity=".7" />
        </g>
      </defs>
      <ellipse cx="182" cy="82" rx="123" ry="100" fill="url(#halo)" />
      <g stroke="#78dbbf" strokeWidth=".7" opacity=".17" transform="translate(186 108)">
        {grid.map((i) => (
          <path key={i} d={'M-240 ' + (i - 126) + 'l420 221 M-240 ' + (i + 126) + 'l420 -221'} />
        ))}
      </g>
      <g stroke="#78e2c1" strokeWidth=".8">
        <path d="M48 35 266 150M97 155 300 48M186 0V144" strokeDasharray="3 4" opacity=".6" />
        <path d="M132 101 186 73 240 101 186 129Z" fill="#43dfaf" fillOpacity=".1" />
        <path d="M132 101v5l54 28 54-28v-5M186 129v5" opacity=".55" />
      </g>
      <g transform="translate(186 62)" stroke="#95ffe0" strokeWidth="1.2">
        <use href="#isoBox" />
        <g strokeWidth=".7" opacity=".63">
          {[-19, 0, 19].map((x) => (
            <path
              key={x}
              d={
                'M' +
                (x / 2 - 19) +
                ' ' +
                (-32 - (x * 10) / 38) +
                'l38 20v44 M' +
                (x / 2 + 19) +
                ' ' +
                (-32 + (x * 10) / 38) +
                'l-38 20v44'
              }
            />
          ))}
          {[-11, 0, 11].map((y) => (
            <path key={y} d={'M-38 ' + y + 'l38 20 38-20'} />
          ))}
        </g>
      </g>
      <g stroke="#8ce7d0">
        <use href="#isoBox" transform="translate(109 76) scale(.32)" strokeWidth="2.7" opacity=".63" />
        <use href="#isoBox" transform="translate(253 39) scale(.23)" strokeWidth="3.6" opacity=".76" />
      </g>
      <g fill="#95ffe2">
        {[
          [132, 101],
          [240, 101],
          [186, 129],
          [81, 52],
          [261, 69],
          [148, 40],
          [224, 40],
          [186, 60],
          [186, 20],
          [186, 104],
        ].map(([x, y]) => (
          <circle key={x + '-' + y} cx={x} cy={y} r="2" />
        ))}
      </g>
    </svg>
  )
}
