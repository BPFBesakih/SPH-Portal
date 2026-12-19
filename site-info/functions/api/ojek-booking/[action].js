import {handleOjekBooking} from '../../../lib/ojek-booking.mjs';

export const onRequest = ({request, env}) => handleOjekBooking(request, env);
