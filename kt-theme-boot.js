// Theme applied before first paint (same code as the former inline head script).
// html.kt-js lets the stylesheet hide covers until they load; if the script that reveals them
// (kt-skeleton.js) has not run after 4 seconds, the class is removed and covers are plainly visible.
(function(){var d=document.documentElement;d.classList.add('kt-js');setTimeout(function(){if(!window.__ktSkeletonReady)d.classList.remove('kt-js');},4000);})();
(function(){try{var m=localStorage.getItem('kutadgu-theme');if(m!=='day'&&m!=='night'){m=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'night':'day';}document.documentElement.setAttribute('data-theme',m);var c=m==='night'?'#1B1714':'#F6F2E9';var t=document.querySelector('meta[name="theme-color"]');if(!t){t=document.createElement('meta');t.name='theme-color';document.head.appendChild(t);}t.content=c;}catch(e){}})();
