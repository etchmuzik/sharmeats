import type { ReactNode } from 'react';
import Image from 'next/image';

type Art = 'burger' | 'pizza' | 'bag' | 'shawarma' | 'rider' | 'coast' | 'chef';

function Artwork({ art }: { art: Art }) {
  const bySea = art === 'rider' || art === 'coast';
  return (
    <div className={'sg-art sg-art-' + art} aria-hidden="true" dir="ltr">
      <div className="sg-sun">{bySea && <div className="sg-scenery"/>}</div>
      {art === 'coast' ? (
        <svg className="sg-pin" viewBox="0 0 124 157">
          <path d="M62 154S3 103 3 62a59 59 0 0 1 118 0c0 41-59 92-59 92Z" fill="#ff6544" stroke="#1d3327" strokeWidth="5"/>
          <circle cx="62" cy="62" r="33" fill="#f8f5eb"/>
          <path d="M54 50v7m16-7v7M48 68q14 20 28 0" fill="none" stroke="#1d3327" strokeWidth="5" strokeLinecap="round"/>
        </svg>
      ) : (
        <Image className="sg-cutout" src={'/story-art/' + art + '.webp'} alt="" width={520} height={520} priority unoptimized/>
      )}
      <svg className="sg-rays" viewBox="0 0 110 92" fill="currentColor">
        <path d="M73 62C57 49 21 23 26 17s33 21 47 45ZM55 81C33 82 0 77 2 70S41 74 55 81ZM94 46C81 27 71 1 78 1s12 21 16 45Z"/>
      </svg>
      {!bySea && <svg className="sg-smile" viewBox="0 0 200 200">
        <polygon fill="#f8f5eb" points={Array.from({ length: 44 }, (_, i) => {
          const a = i * Math.PI / 22, r = i % 2 ? 91 : 100;
          return [100 + r * Math.sin(a), 100 - r * Math.cos(a)].map(v => v.toFixed(1)).join(',');
        }).join(' ')}/>
        <g fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round">
          <path d="M78 65v23M122 65v23M53 112c11 49 83 49 94 0M44 117l16-9m80 0 16 9"/>
        </g>
      </svg>}
    </div>
  );
}

export function GuideHero({ title, intro, art, children }: {
  title: ReactNode;
  intro?: ReactNode;
  art: Art;
  children?: ReactNode;
}) {
  return (
    <div className="sg-hero">
      <div className="sg-wrap sg-hero-inner">
        <h1>{title}<span aria-hidden="true">.</span></h1>
        <Artwork art={art}/>
        {intro && <p className="sg-deck">{intro}</p>}
        {children && <div className="sg-actions">{children}</div>}
      </div>
    </div>
  );
}

export function Arrow({ down = false }: { down?: boolean }) {
  return (
    <svg className={down ? 'sg-down' : 'sg-arrow'} aria-hidden="true" viewBox="0 0 24 24" width="20" height="20"
      fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2">
      <path d={down ? 'M12 3v18m-7-7 7 7 7-7' : 'M5 19 19 5M5 5h14v14'}/>
    </svg>
  );
}
