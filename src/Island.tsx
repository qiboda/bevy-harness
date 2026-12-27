import { memo } from 'react'

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const noise = (n: number) => Math.abs(Math.sin(n * 471.42 + 885.13) * 836.6) % 1
const tops = ['#65cb8b', '#69d895', '#80dc98', '#81dd9b', '#5ac38d']
const stone = ['#314364', '#324969', '#3e5175', '#364969', '#445679']
const water = ['#48eee0', '#52d7dc', '#68eae8', '#31dcd9']

function Pine({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <g transform={'translate(' + x + ' ' + y + ') scale(' + size + ')'}>
      <path d="M-6 2 11 -5 28 2 8 10Z" fill="#173444" opacity=".24" />
      <path d="M-3 2V-32H4V1L0 4Z" fill="#4a3a48" />
      {[0, 1, 2].map((i) => (
        <g key={i} transform={'translate(0 ' + -i * 17 + ') scale(' + (1 - i * 0.14) + ')'}>
          <path d="M0 -46 20 -15 0 -6 -20 -15Z" fill={['#138473', '#19ae88', '#41cf96'][i]} />
          <path d="M0 -46 20 -15 0 -6Z" fill="#124159" opacity=".54" />
          <path d="M0 -46 -20 -15 -8 -19Z" fill="#b3ffe1" opacity=".3" />
        </g>
      ))}
    </g>
  )
}

function Cabin() {
  return (
    <g transform="translate(348 208)">
      <path d="M-52 8 5 -13 80 10 12 36Z" fill="#17334a" opacity=".25" />
      <path d="M-43 -26 -17 -50 8 -5V27L-43 2Z" fill="#ca7457" />
      <path d="M8 -9 49 -31V7L8 27Z" fill="#873f43" />
      <path d="M-51 -25 -18 -57 27 -80 56 -32 9 -8 -18 -52 -46 -22Z" fill="#263858" />
      <path d="M-18 -57 27 -80 56 -32 9 -8Z" fill="#426183" />
      <path d="M-18 -57 27 -80 31 -74 -14 -52Z" fill="#7798aa" />
      {range(5).map((i) => (
        <path
          key={i}
          d={'M' + (-12 + i * 5) + ' ' + (-47 + i * 8) + 'l45 -23'}
          stroke="#243851"
          strokeWidth="2"
        />
      ))}
      <path d="M-51 -25 -18 -57 10 -9 57 -32" fill="none" stroke="#172c43" strokeWidth="5" />
      <path d="M-51 -25 -18 -57 10 -9" fill="none" stroke="#f7bb7d" strokeWidth="2.5" />
      <path d="M-32 7V-19l14 7v26Z" fill="#5a3b45" />
      <path
        d="M-12 -9 2 -2V13L-12 6ZM-23 -32 -14 -27V-18L-23 -23ZM16 -4 27 -10V5L16 10ZM32 -12 42 -17V-3L32 2Z"
        fill="#fff1a2"
      />
      <ellipse cx="1" cy="-6" rx="56" ry="41" fill="url(#windowGlow)" />
      <path d="M24 -58V-89l13 5v18l-8 5Z" fill="#653f50" />
      <path d="M21 -84v-7l9 -4 10 5v7l-9 4Z" fill="#b0645c" />
      <path d="M21 -91 30 -95 40 -90 31 -86Z" fill="#ffa67e" />
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x={25 + i * i * 3}
          y={-116 - i * 20}
          rx="2"
          width={12 + i * 3}
          height={12 + i * 3}
          fill="#d9edff"
          opacity={0.36 - i * 0.085}
        />
      ))}
    </g>
  )
}

function terrain(i: number, j: number) {
  const key = i * 10 + j
  const edge = Math.hypot(i - 4.5, j - 4.5)
  if (edge > 5.15 + noise(key) * 0.7) return null
  const river = i === (j < 4 ? 4 : 5) || i === (j >= 5 ? 6 : 5)
  const hill = i < 3 || (i > 6 && j < 6)
  const height = river ? 0 : hill ? 24 + Math.max(0, 2 - i) * 14 : 10
  const x = 260 + (i - j) * 22
  const y = 224 + (i + j - 9) * 11 - height
  const cliff = range(3 + Math.round(noise(key + 18) * 2) - Math.max(0, Math.floor(edge - 3)))
  const top = river ? water : tops
  return (
    <g key={key} transform={'translate(' + x + ' ' + y + ')'}>
      {cliff.map((k) => (
        <g key={k} transform={'translate(0 ' + (k * 20 + 9) + ')'}>
          <path
            d="M-22 -1 0 10 22 -1V20L0 31 -22 20Z"
            fill={stone[Math.floor(noise(key + k * 17) * stone.length)]}
          />
          <path d="M0 10 22 -1V20L0 31Z" fill="#131d37" opacity=".54" />
          <path d="M-22 -1 0 10 22 -1V20L0 31 -22 20Z" fill="#131d37" opacity={k * 0.15} />
        </g>
      ))}
      <path d="M-22 0 0 11 22 0V10L0 21 -22 10Z" fill={river ? '#1996ad' : '#309478'} />
      <path d="M0 11 22 0V10L0 21Z" fill="#154a57" opacity=".5" />
      <path
        d="M-22 0 0 -11 22 0 0 11Z"
        fill={top[Math.floor(noise(key + 7) * top.length)]}
        strokeWidth=".5"
        stroke={top[0]}
      />
      {river ? (
        <>
          <path d="M-14 0 -7 -3M4 3 13 -1" opacity=".73" stroke="#d5fff5" strokeWidth="2" />
          {j === 9 && (
            <>
              <path d="M-22 0 0 11V143L-22 132Z" fill="url(#fall)" />
              <path d="M-19 4V88M-7 9V60M-11 43V115" stroke="#b3fff8" opacity=".48" strokeWidth="2" />
            </>
          )}
        </>
      ) : (
        noise(key + 4) > 0.45 && (
          <path d="M-11 1 -7 -1 -3 1 -7 3Z M6 -4 10 -6 14 -4 10 -2Z" fill="#b9f8b0" />
        )
      )}
      {[2, 4, 6, 10, 13, 16, 21, 25, 30, 32, 48, 61, 78, 83, 86, 95].includes(key) && (
        <Pine x={0} y={1} size={0.65 + noise(key) * 0.72} />
      )}
      {[7, 18, 34, 38, 47, 73, 76, 85, 94].includes(key) && (
        <path d="M-9 -5 0 -10 9 -5V1L0 5 -9 1Z" fill="#697590" />
      )}
    </g>
  )
}

export const Island = memo(function Island() {
  return (
    <svg className="island" viewBox="0 0 520 520" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="fall" x2="0" y2="1">
          <stop stopColor="#7dfcf1" />
          <stop offset=".5" stopColor="#25b8d7" />
          <stop offset="1" stopColor="#35cce8" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="windowGlow">
          <stop stopColor="#ffd06b" stopOpacity=".55" />
          <stop offset="1" stopColor="#ff994f" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g fill="#baede4">
        {range(100).map((i) => (
          <circle
            key={i}
            cx={noise(i) * 520}
            cy={noise(i + 66) * 460}
            r={0.4 + noise(i + 7)}
            opacity={noise(i + 6) * 0.6}
          />
        ))}
        {[
          [98, 133],
          [276, 61],
          [456, 301],
          [124, 386],
          [348, 370],
          [420, 112],
          [169, 78],
        ].map(([x, y]) => (
          <path
            key={x}
            transform={'translate(' + x + ' ' + y + ')'}
            d="M0 -6 1.2 -1 6 0 1 1 0 6 -1 1 -6 0 -1 -1Z"
          />
        ))}
      </g>
      <g stroke="#86f5cb" opacity=".22" strokeDasharray="3 6">
        <path d="M28 259 260 143 492 259 260 375Z M260 375V445 M76 282V342 M444 282V344" />
      </g>
      {range(19).map((sum) =>
        range(10).map((i) => (sum - i >= 0 && sum - i < 10 ? terrain(i, sum - i) : null)),
      )}
      <Cabin />
      <Pine x={377} y={252} size={0.85} />
      <Pine x={406} y={249} size={0.65} />
      <Pine x={139} y={245} size={1.06} />
      <Pine x={176} y={269} size={0.73} />
    </svg>
  )
})
