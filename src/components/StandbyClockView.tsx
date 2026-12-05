import { useEffect, useState } from 'react';
import { StandbyConfig } from '../types/program';

interface StandbyClockViewProps {
  config: StandbyConfig;
  compact?: boolean;
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export function StandbyClockView({ config, compact = false }: StandbyClockViewProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const timeMain = config.showSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const weekday = WEEKDAYS[now.getDay()];
  const dateText = `${year}-${month}-${day} ${weekday}`;

  if (config.clockStyle === 'minimal') {
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center p-6 text-center select-none"
        style={{ backgroundColor: config.bgColor, color: config.textColor }}
      >
        <div
          className={`font-mono-tabular font-light tracking-wider leading-none ${
            compact ? 'text-4xl' : 'text-[clamp(3.25rem,10vw,8.5rem)]'
          }`}
        >
          {timeMain}
        </div>
        {(config.showDate || config.promptText.trim()) && (
          <div
            className="w-16 h-px my-4 opacity-30"
            style={{ backgroundColor: config.textColor }}
          />
        )}
        {config.showDate && (
          <div
            className={`font-mono-tabular opacity-75 ${
              compact ? 'text-xs' : 'text-base sm:text-xl'
            }`}
          >
            {dateText}
          </div>
        )}
        {config.promptText.trim() && (
          <div
            className={`mt-2 opacity-85 tracking-wide ${
              compact ? 'text-xs' : 'text-sm sm:text-lg'
            }`}
          >
            {config.promptText}
          </div>
        )}
      </div>
    );
  }

  if (config.clockStyle === 'dual') {
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center p-6 text-center select-none"
        style={{ backgroundColor: config.bgColor, color: config.textColor }}
      >
        {config.showDate && (
          <div
            className={`font-mono-tabular uppercase tracking-widest opacity-70 mb-3 ${
              compact ? 'text-[11px]' : 'text-sm sm:text-xl'
            }`}
          >
            {dateText}
          </div>
        )}
        <div className="flex items-baseline justify-center gap-2 font-mono-tabular font-semibold leading-none">
          <span
            className={
              compact ? 'text-4xl' : 'text-[clamp(3.5rem,12vw,10rem)]'
            }
          >
            {hh}:{mm}
          </span>
          {config.showSeconds && (
            <span
              className={`opacity-65 ${
                compact ? 'text-xl' : 'text-[clamp(1.75rem,5vw,4.5rem)]'
              }`}
            >
              {ss}
            </span>
          )}
        </div>
        {config.promptText.trim() && (
          <div
            className={`mt-5 font-medium tracking-wide opacity-85 ${
              compact ? 'text-xs' : 'text-base sm:text-2xl'
            }`}
          >
            {config.promptText}
          </div>
        )}
      </div>
    );
  }

  // Default: 'modern'
  return (
    <div
      className="w-full h-full flex flex-col items-center justify-center p-6 text-center select-none"
      style={{ backgroundColor: config.bgColor, color: config.textColor }}
    >
      <div
        className={`font-mono-tabular font-semibold tracking-tight leading-none ${
          compact ? 'text-4xl' : 'text-[clamp(3.5rem,11vw,9.5rem)]'
        }`}
      >
        {timeMain}
      </div>
      {config.showDate && (
        <div
          className={`font-mono-tabular mt-4 opacity-75 ${
            compact ? 'text-xs' : 'text-base sm:text-2xl'
          }`}
        >
          {dateText}
        </div>
      )}
      {config.promptText.trim() && (
        <div
          className={`mt-3 font-medium opacity-85 ${
            compact ? 'text-xs' : 'text-sm sm:text-xl'
          }`}
        >
          {config.promptText}
        </div>
      )}
    </div>
  );
}
