import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Globe, Leaf, Lock, ShoppingCart, Sparkles } from 'lucide-react';

const DUMMY_ITEMS = [
  { name: 'Neelamari Hair Powder', weight: '40gm', price: '₹50', tone: 'from-emerald-100 to-teal-50', tag: 'Best Seller' },
  { name: 'Kasthurimanjal Powder', weight: '50gm', price: '₹40', tone: 'from-amber-100 to-yellow-50', tag: 'Pure' },
  { name: 'Rosemary Water', weight: '100ml', price: '₹180', tone: 'from-sky-100 to-emerald-50', tag: 'New' },
  { name: 'Alovera Gel', weight: '60gm', price: '₹120', tone: 'from-lime-100 to-emerald-50', tag: 'Herbal' },
  { name: 'Passion Fruit Squash', weight: '620gm', price: '₹170', tone: 'from-orange-100 to-amber-50', tag: 'Fresh' },
  { name: 'Chia Seed', weight: '180gm', price: '₹120', tone: 'from-stone-200 to-slate-100', tag: 'Natural' },
];

export default function CatalogPreviewPage() {
  return (
    <div className="space-y-4 pb-8">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/more"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-brand-900">Catalog Website</h1>
            <p className="text-xs text-slate-500">Future storefront preview</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-gold-100 px-3 py-1 text-[11px] font-bold text-gold-800">
          <Lock className="h-3 w-3" /> Future Hook
        </span>
      </div>

      {/* Blurred & Locked Dummy Catalog Grid with Floating Lock Card */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-3.5 shadow-card">
        {/* Blurred Dummy UI */}
        <div className="pointer-events-none select-none space-y-3 blur-[3px] opacity-75" aria-hidden="true">
          <div className="flex items-center justify-between rounded-xl bg-brand-800 px-3.5 py-2.5 text-white">
            <div className="flex items-center gap-2">
              <Leaf className="h-4 w-4 text-gold-300" />
              <span className="text-xs font-bold tracking-wide">MY SYNERGY STORE</span>
            </div>
            <div className="flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[10px] font-bold">
              <ShoppingCart className="h-3 w-3" /> 0
            </div>
          </div>

          <div className="flex gap-1.5 overflow-hidden">
            {['All', 'Powders', 'Oils & Water', 'Gels', 'Squashes'].map((cat, idx) => (
              <span
                key={cat}
                className={`rounded-full px-3 py-1 text-[11px] font-bold ${
                  idx === 0 ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {cat}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {DUMMY_ITEMS.map((item) => (
              <div key={item.name} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className={`relative flex h-24 items-center justify-center bg-gradient-to-br ${item.tone}`}>
                  <Leaf className="h-9 w-9 text-brand-700/50" />
                  <span className="absolute left-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[9px] font-bold text-brand-800">
                    {item.tag}
                  </span>
                  <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/60 text-white">
                    <Lock className="h-2.5 w-2.5" />
                  </span>
                </div>
                <div className="p-2.5">
                  <p className="truncate text-xs font-bold text-slate-900">{item.name}</p>
                  <p className="text-[10px] text-slate-500">{item.weight}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-sm font-extrabold text-brand-800">{item.price}</span>
                    <span className="inline-flex items-center gap-1 rounded-lg bg-brand-800 px-2 py-1 text-[10px] font-bold text-white">
                      <ShoppingCart className="h-3 w-3" /> Add
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Center Lock Overlay */}
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900/15 p-5 backdrop-blur-[1px]">
          <div className="w-full max-w-sm rounded-2xl border border-white/60 bg-white/95 p-5 text-center shadow-2xl">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-800 text-gold-300 shadow-md">
              <Lock className="h-6 w-6" />
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
              <Sparkles className="h-3 w-3" /> Marked for Future
            </span>
            <h2 className="mt-2 text-lg font-extrabold text-brand-900">
              Online Catalog Website
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              പ്രൊഡക്റ്റ് ഫോട്ടോകൾ, കാറ്റഗറി ഫിൽറ്റർ, Add to Cart &amp; WhatsApp ഓർഡർ എന്നിവയുള്ള പബ്ലിക് വെബ്സൈറ്റ് ഭാവിയിൽ ഇവിടെ അൺലോക്ക് ആകും.
            </p>
            <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-[11px] text-slate-600">
              <p className="flex items-center gap-1.5 font-bold text-brand-800">
                <Globe className="h-3.5 w-3.5" /> Backend Hook Ready
              </p>
              <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                GET /api/products/public-catalog/
              </p>
            </div>
            <Link to="/more" className="btn-primary mt-4 inline-flex w-full justify-center py-2.5 text-xs font-bold">
              Back to More
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
