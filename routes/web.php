<?php

use App\Http\Controllers\AuthController;
use App\Http\Controllers\RespondentController;
use Illuminate\Support\Facades\Route;

Route::get('/', function () {
    return response()->file(public_path('index.html'));
});

Route::prefix('api')->group(function () {
    Route::post('/login', [AuthController::class, 'login']);
    Route::post('/logout', [AuthController::class, 'logout']);
    Route::get('/me', [AuthController::class, 'me']);

    Route::middleware('auth')->group(function () {
        Route::get('/respondents', [RespondentController::class, 'index']);
        Route::post('/respondents', [RespondentController::class, 'store']);
        Route::delete('/respondents/{respondent}', [RespondentController::class, 'destroy']);
        Route::post('/respondents/{respondent}/tabulate', [RespondentController::class, 'tabulate']);
        Route::get('/excel/download', [RespondentController::class, 'downloadMasterExcel']);
        Route::post('/excel/rebuild', [RespondentController::class, 'rebuildMasterExcel']);
    });
});
