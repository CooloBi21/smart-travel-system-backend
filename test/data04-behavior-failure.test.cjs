const test=require('node:test');
const assert=require('node:assert/strict');
const {FavoritesRepository}=require('../dist/favorites/favorites.repository');
const {BookingsService}=require('../dist/bookings/bookings.service');

test('favorite add and remove succeed when behavior storage fails',async()=>{
  const db={query:async sql=>{if(sql.includes('behavior_logs')) throw new Error('simulated behavior failure');return {rowCount:1,rows:[{id:1}]};}};
  const repository=new FavoritesRepository(db);
  assert.equal(await repository.add(1,2),true);
  await assert.doesNotReject(()=>repository.remove(1,2));
});

test('committed booking succeeds when behavior storage fails',async()=>{
  const booking={id:7,tourDepartureId:8,guestCount:1,unitPrice:100,status:'PENDING'};
  const db={withTransaction:async()=>({booking,totalAmount:100}),query:async()=>{throw new Error('simulated behavior failure');}};
  let notified=false;
  const service=new BookingsService(db,{}, {emitToUser:()=>{notified=true;}},{});
  const result=await service.createBooking(1,{tourDepartureId:8,guestCount:1});
  assert.equal(result.booking.id,7); assert.ok(notified);
});
