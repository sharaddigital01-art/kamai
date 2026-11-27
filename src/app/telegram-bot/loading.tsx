export default function TelegramBotLoadingSkeleton() {
  return (
    <div className="space-y-6 pt-2 pb-20 max-w-xl mx-auto px-3 sm:px-4 animate-pulse">
      <div className="h-32 w-full rounded-3xl bg-gradient-to-tr from-[#134024]/30 to-[#0088cc]/30" />
      <div className="h-44 w-full rounded-3xl bg-white shadow-sm ring-1 ring-black/5" />
      <div className="h-56 w-full rounded-3xl bg-white shadow-sm ring-1 ring-black/5" />
    </div>
  );
}
