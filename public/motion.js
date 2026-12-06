// Анимации VEBORA на GSAP + ScrollTrigger (public/vendor/gsap, версия 3.15.1).
// Это слой поверх сайта, а не его основа:
//  - hero виден сразу и без JS — GSAP его не скрывает;
//  - при prefers-reduced-motion GSAP не загружается вовсе, а если он не загрузился —
//    работает прежнее CSS-появление из script.js.
//  - файл подключён с defer и выполняется после script.js, не задерживая первый экран.
// Производительность: момент появления блоков ловит IntersectionObserver (дёшево),
// GSAP только анимирует. ScrollTrigger используется лишь для нескольких эффектов,
// привязанных к прокрутке, и создаётся, когда браузер свободен.
(() => {
  "use strict";

  const whenIdle = (callback) => ("requestIdleCallback" in window
    ? window.requestIdleCallback(callback, { timeout: 1500 })
    : window.setTimeout(callback, 200));

  const loadScript = (src) => new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });

  // Точка входа (вызывается в конце файла). GSAP (~118 КБ, ~0.3 с разбора на слабом телефоне) грузится
  // лениво — при первом действии посетителя (прокрутка, касание, клавиша). До этого
  // анимировать нечего: первый экран и видимые блоки проявляет лёгкий CSS-вариант.
  // Когда GSAP готов, он забирает всё, что ещё не показано.
  const INTENT_EVENTS = ["scroll", "wheel", "touchstart", "pointerdown", "keydown"];
  window.loadVeboraMotion = ({ revealObserver } = {}) => {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      INTENT_EVENTS.forEach((type) => window.removeEventListener(type, start));
      loadScript("/vendor/gsap/gsap.min.js")
        .then(() => loadScript("/vendor/gsap/ScrollTrigger.min.js"))
        .then(() => initVeboraMotion(revealObserver))
        .catch(() => { /* Без GSAP сайт продолжает работать на CSS-анимациях. */ });
    };
    INTENT_EVENTS.forEach((type) => window.addEventListener(type, start, { passive: true }));
    // Страницу открыли уже прокрученной (якорь, возврат «назад») — посетитель уже листает.
    if (window.scrollY > 0) start();
  };

  function initVeboraMotion(revealObserver) {
    const { gsap, ScrollTrigger } = window;
    if (!gsap || !ScrollTrigger || !("IntersectionObserver" in window)) return false;
    try {
      // CSS-наблюдатель больше не нужен: оставшиеся блоки берёт GSAP.
      revealObserver?.disconnect();
      document.documentElement.classList.add("gsap-motion");

      // 1. Появление блоков. Исходное состояние (прозрачность и сдвиг) задаёт CSS
      //    (.js .reveal:not(.is-visible)), GSAP плавно доводит до нормы группами.
      const queue = [];
      let flushPending = false;
      const animateIn = (elements) => gsap.to(elements, {
        opacity: 1,
        y: 0,
        duration: 0.85,
        ease: "power3.out",
        // Каскад не длиннее ~0.45 с, даже если в группе много блоков.
        stagger: Math.min(0.09, 0.45 / Math.max(elements.length, 1)),
        overwrite: true,
        onComplete() {
          elements.forEach((element) => {
            element.classList.add("is-visible");
            gsap.set(element, { clearProps: "opacity,transform" });
          });
        },
      });
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          observer.unobserve(entry.target);
          queue.push(entry.target);
        });
        if (queue.length && !flushPending) {
          flushPending = true;
          requestAnimationFrame(() => {
            flushPending = false;
            animateIn(queue.splice(0));
          });
        }
      }, { threshold: 0.12, rootMargin: "0px 0px -8% 0px" });
      document.querySelectorAll(".reveal:not(.is-visible)").forEach((element) => observer.observe(element));

      // 2–5. Эффекты, привязанные к прокрутке, — после первой отрисовки.
      whenIdle(() => {
        try {
          gsap.registerPlugin(ScrollTrigger);
          const mm = gsap.matchMedia();

          // 2. Hero: при уходе с первого экрана текст и демо разъезжаются с разной скоростью.
          mm.add("(min-width: 992px)", () => {
            const tl = gsap.timeline({ scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: 0.6 } });
            tl.to(".hero-copy", { y: -48, opacity: 0.35, ease: "none" }, 0)
              .to(".hero-device-stage", { yPercent: -7, ease: "none" }, 0);
          });

          // 3. Этапы работы: соединительные линии прорисовываются по ходу прокрутки.
          const lines = document.querySelectorAll("#process .process-line");
          if (lines.length) {
            gsap.fromTo(lines, { scaleX: 0 }, {
              scaleX: 1,
              transformOrigin: "left center",
              ease: "none",
              stagger: 0.15,
              scrollTrigger: { trigger: "#process .process-grid", start: "top 82%", end: "top 40%", scrub: 0.5 },
            });
          }

          // 4. Тарифы: выделенный тариф слегка «поднимается» навстречу.
          mm.add("(min-width: 992px)", () => {
            gsap.fromTo("#pricing .price-featured", { y: 24 }, {
              y: -8,
              ease: "none",
              scrollTrigger: { trigger: "#pricing .pricing-grid", start: "top bottom", end: "bottom center", scrub: 0.8 },
            });
          });

          // 5. Контакты: декоративная орбита медленно вращается при прокрутке.
          gsap.to("#contact .aside-orbit", {
            rotate: 45,
            ease: "none",
            scrollTrigger: { trigger: "#contact", start: "top bottom", end: "bottom top", scrub: 1 },
          });
        } catch (error) {
          console.warn("VEBORA scroll effects disabled", error);
        }
      });
      return true;
    } catch (error) {
      console.warn("VEBORA motion disabled", error);
      document.documentElement.classList.remove("gsap-motion");
      // Возвращаем блоки, которые не успели проявиться.
      document.querySelectorAll(".reveal:not(.is-visible)").forEach((element) => element.classList.add("is-visible"));
      return false;
    }
  }

  // Вызывать после того, как контент поменял высоту (подгрузка из CMS).
  // Несколько вызовов подряд склеиваются в один пересчёт.
  let refreshTimer = 0;
  window.refreshVeboraMotion = () => {
    if (!document.documentElement.classList.contains("gsap-motion")) return;
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => window.ScrollTrigger?.refresh(), 250);
  };

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!reducedMotion && window.__veboraReady) window.loadVeboraMotion({ revealObserver: window.__veboraRevealObserver });
})();
