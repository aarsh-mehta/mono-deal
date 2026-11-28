import { useEffect, useState } from "react";

function read(): { w: number; h: number } {
  if (typeof window === "undefined") return { w: 1280, h: 800 };
  return { w: window.innerWidth, h: window.innerHeight };
}

/** The window's inner size, kept current on resize and orientation change. */
export function useViewportSize(): { w: number; h: number } {
  const [size, setSize] = useState(read);

  useEffect(() => {
    const update = () =>
      setSize((prev) => {
        const next = read();
        return prev.w === next.w && prev.h === next.h ? prev : next;
      });
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);

  return size;
}
