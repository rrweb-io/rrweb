// happy-dom's document.open() leaves an empty page behind. Browsers leave
// nothing, and the replayer needs that to add the recorded page.
let owner: object = document;
while (!Object.prototype.hasOwnProperty.call(owner, 'open'))
  owner = Object.getPrototypeOf(owner) as object;
const prototype = owner as { open(this: Document): Document };
const open = prototype.open;
prototype.open = function () {
  open.call(this);
  this.replaceChildren();
  return this;
};
