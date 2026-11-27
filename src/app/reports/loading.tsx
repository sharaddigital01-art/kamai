export default function ReportsLoadingSkeleton() {
  return (
    <div className="space-y-5 pt-2 pb-20 max-w-xl mx-auto px-3 sm:px-4 animate-pulse">
      <div className="h-40 w-full rounded-3xl bg-gradient-to-tr from-[#134024]/30 to-[#169443]/30" />
      <div className="h-12 w-full rounded-2xl bg-white shadow-sm ring-1 ring-black/5" />
      <div className="h-52 w-full rounded-3xl bg-white shadow-sm ring-1 ring-black/5" />
      <div className="h-44 w-full rounded-3xl bg-white shadow-sm ring-1 ring-black/5" />
    </div>
  );
}
