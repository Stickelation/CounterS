const field=id=>document.getElementById(id);
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function update(){
  const [cost,high,low,chance]=['cost','high','low','chance'].map(id=>{
    const raw=field(id).value.trim();
    return raw===''?NaN:Number(raw);
  });
  const valid=[cost,high,low,chance].every(n=>Number.isFinite(n)&&n>=0&&n<=1000000)
    && cost>=0.01 && chance<=100;
  const value=(high*chance+low*(100-chance))/100;
  const profit=value-cost;
  const roi=profit/cost*100;
  field('value').textContent=valid?usd.format(value):'—';
  field('profit').textContent=valid?usd.format(profit):'—';
  field('roi').textContent=valid?(roi>0?'+':'')+roi.toFixed(2)+'%':'—';
}
document.addEventListener('input',update);
update();
